use anyhow::{ensure, Result};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::{
    path::Path,
    ptr::{null, null_mut},
};
use windows_sys::Win32::{Foundation::LocalFree, Security::Cryptography::*};

#[derive(Clone, Default, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub enum Orientation {
    #[default]
    Auto,
    Portrait,
    Landscape,
    ReversePortrait,
    ReverseLandscape,
}

impl Orientation {
    fn is_auto(&self) -> bool {
        matches!(self, Self::Auto)
    }
}

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct Layout {
    pub version: u64,
    #[serde(default, skip_serializing_if = "crate::schedule::Settings::is_default")]
    pub monitoring: crate::schedule::Settings,
    #[serde(default, skip_serializing_if = "Orientation::is_auto")]
    pub orientation: Orientation,
    pub cards: Vec<Card>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub landscape: Option<Vec<Card>>,
}

#[derive(Clone, Copy, Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct Rect {
    x: u16,
    y: u16,
    w: u16,
    h: u16,
}

impl Rect {
    fn valid(self) -> bool {
        (150..=1000).contains(&self.w)
            && (150..=1000).contains(&self.h)
            && self.x <= 1000 - self.w
            && self.y <= 1000 - self.h
    }
}

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct Card {
    pub id: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub chart: bool,
    label: String,
    pub metric: String,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub parts: Option<Vec<crate::discord_panel::Part>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub process: Option<String>,
    color: String,
    bar: bool,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub rect: Option<Rect>,
}

fn present<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(deserializer).map(Some)
}

impl Default for Layout {
    fn default() -> Self {
        let cards = [
            ("cpu", "Процессор", "#70e3ba"),
            ("ram", "Память", "#a9a3fa"),
        ]
        .into_iter()
        .map(|(metric, label, color)| Card {
            id: metric.into(),
            chart: false,
            label: label.into(),
            metric: metric.into(),
            parts: None,
            process: None,
            color: color.into(),
            bar: true,
            rect: None,
        })
        .collect();
        Self {
            version: 1,
            monitoring: Default::default(),
            orientation: Orientation::Auto,
            cards,
            landscape: None,
        }
    }
}
impl Card {
    pub fn key(&self) -> String {
        match &self.process {
            Some(name) => format!("process.watch:{name}"),
            None => self.metric.clone(),
        }
    }
}
impl Layout {
    pub fn all_cards(&self) -> impl Iterator<Item = &Card> {
        self.cards.iter().chain(self.landscape.iter().flatten())
    }

    pub fn protocol(&self) -> u8 {
        if self.all_cards().any(|c| c.metric.starts_with("discord.")) {
            return 6;
        }
        if self.landscape.is_some() || self.cards.iter().any(|c| c.rect.is_some()) {
            return 5;
        }
        if !self.monitoring.is_default() || self.cards.iter().any(|c| c.chart) {
            return 4;
        }
        if !self.orientation.is_auto() || self.cards.iter().any(|c| c.metric.starts_with("media."))
        {
            3
        } else if self
            .cards
            .iter()
            .any(|c| !matches!(c.metric.as_str(), "cpu" | "ram"))
        {
            2
        } else {
            1
        }
    }
    pub fn has(&self, metric: &str) -> bool {
        self.all_cards().any(|c| c.metric == metric)
    }
    pub fn selected(&self) -> std::collections::BTreeSet<String> {
        self.all_cards()
            .filter(|c| crate::catalog::sensor(&c.metric).is_some())
            .map(Card::key)
            .collect()
    }
    pub fn valid(&self) -> bool {
        let mut ids = std::collections::HashSet::new();
        self.monitoring.valid()
            && std::iter::once(&self.cards)
                .chain(&self.landscape)
                .all(|cards| {
                    (1..=12).contains(&cards.len())
                        && cards.iter().all(|c| {
                            c.rect.is_some() == cards[0].rect.is_some()
                                && c.rect.is_none_or(Rect::valid)
                        })
                })
            && self.all_cards().all(|c| {
                (1..=47).contains(&c.id.len())
                    && c.id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
                    && ids.insert(&c.id)
                    && !c.label.trim().is_empty()
                    && c.label.chars().count() <= 32
                    && !c.label.chars().any(char::is_control)
                    && crate::catalog::all().any(|item| item.id == c.metric)
                    && crate::discord_panel::valid_parts(c)
                    && (!c.chart
                        || crate::catalog::sensor(&c.metric).is_some_and(|d| d.intervals()[1] > 0))
                    && match (&c.process, c.metric.as_str()) {
                        (Some(name), "process.watch") => {
                            !name.trim().is_empty()
                                && name.trim() == name
                                && name.chars().count() <= 80
                                && !name
                                    .chars()
                                    .any(|ch| ch.is_control() || r#"<>:"/\|?*"#.contains(ch))
                        }
                        (None, "process.watch") | (Some(_), _) => false,
                        _ => true,
                    }
                    && c.color.len() == 7
                    && c.color.starts_with('#')
                    && c.color[1..].bytes().all(|v| v.is_ascii_hexdigit())
            })
    }
}

// DPAPI owns the output buffer. Copy it before releasing it with LocalFree.
pub(crate) fn dpapi(bytes: &[u8], encrypt: bool) -> Result<Vec<u8>> {
    let input = CRYPT_INTEGER_BLOB {
        cbData: bytes.len().try_into()?,
        pbData: bytes.as_ptr().cast_mut(),
    };
    let mut out = CRYPT_INTEGER_BLOB::default();
    unsafe {
        let ok = if encrypt {
            CryptProtectData(
                &input,
                null(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        } else {
            CryptUnprotectData(
                &input,
                null_mut(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        };
        if ok == 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        let data = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
        LocalFree(out.pbData.cast());
        Ok(data)
    }
}

pub struct Profile {
    pub db: Connection,
    pub layout: Layout,
    pub cert: Vec<u8>,
    pub key: Vec<u8>,
    pub paired: Option<String>,
}
impl Profile {
    pub fn open(folder: &Path) -> Result<Self> {
        std::fs::create_dir_all(folder)?;
        let mut db = Connection::open(folder.join("profile.db"))?;
        db.execute_batch("CREATE TABLE IF NOT EXISTS kv(name TEXT PRIMARY KEY, data BLOB NOT NULL);
            CREATE TABLE IF NOT EXISTS publications(version INTEGER PRIMARY KEY, layout TEXT NOT NULL);")?;
        let identity: Option<Vec<u8>> = db
            .query_row("SELECT data FROM kv WHERE name='identity'", [], |r| {
                r.get(0)
            })
            .optional()?;
        let (cert, key): (Vec<u8>, Vec<u8>) = match identity {
            Some(bytes) => serde_json::from_slice(&dpapi(&bytes, false)?)?,
            None => {
                let identity = rcgen::generate_simple_self_signed(vec!["127.0.0.1".into()])?;
                let pair = (
                    identity.cert.der().to_vec(),
                    identity.key_pair.serialize_der(),
                );
                db.execute(
                    "INSERT INTO kv VALUES ('identity',?1)",
                    [dpapi(&serde_json::to_vec(&pair)?, true)?],
                )?;
                pair
            }
        };
        let paired = db
            .query_row("SELECT data FROM kv WHERE name='pair'", [], |r| r.get(0))
            .optional()?;
        let last: Option<String> = db
            .query_row(
                "SELECT layout FROM publications ORDER BY version DESC LIMIT 1",
                [],
                |r| r.get(0),
            )
            .optional()?;
        let layout = match last {
            Some(data) => serde_json::from_str(&data)?,
            None => {
                let l = Layout::default();
                publish(&mut db, &l)?;
                l
            }
        };
        ensure!(layout.valid(), "Повреждён макет в профиле");
        Ok(Self {
            db,
            layout,
            cert,
            key,
            paired,
        })
    }
}
pub fn publish(db: &mut Connection, layout: &Layout) -> Result<()> {
    ensure!(layout.valid());
    let tx = db.transaction()?;
    tx.execute(
        "INSERT INTO publications(version,layout) VALUES(?1,?2)",
        rusqlite::params![layout.version, serde_json::to_string(layout)?],
    )?;
    tx.execute(
        "DELETE FROM publications WHERE version <= ?1",
        [layout.version.saturating_sub(10)],
    )?;
    tx.commit()?;
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reject_bad_layouts() {
        let mut l = Layout::default();
        assert!(l.valid());
        l.cards.push(l.cards[0].clone());
        assert!(!l.valid());
        l.cards.pop();
        l.cards[1].metric = "bogus".into();
        assert!(!l.valid());
        l.cards[1].metric = "cpu".into();
        l.cards[1].color = "red".into();
        assert!(!l.valid());
    }

    #[test]
    fn freeform_and_landscape_raise_the_required_protocol_independently() -> Result<()> {
        let mut layout = Layout::default();
        assert_eq!(layout.protocol(), 1);
        let legacy = serde_json::to_value(&layout)?;
        assert!(legacy.get("landscape").is_none());
        assert!(legacy["cards"][0].get("rect").is_none());
        layout.orientation = Orientation::ReverseLandscape;
        assert_eq!(layout.protocol(), 3);

        let mut card = layout.cards[0].clone();
        card.id = "wide-cpu".into();
        layout.landscape = Some(vec![card]);
        assert!(layout.valid());
        assert_eq!(layout.protocol(), 5);
        let json = serde_json::to_value(&layout)?;
        assert_eq!(json["orientation"], "reverseLandscape");
        assert_eq!(json["landscape"][0]["id"], "wide-cpu");
        let decoded: Layout = serde_json::from_value(json)?;
        assert!(decoded.valid());
        assert_eq!(decoded.protocol(), 5);

        layout.landscape = None;
        for card in &mut layout.cards {
            card.rect = Some(Rect {
                x: 850,
                y: 0,
                w: 150,
                h: 1000,
            });
        }
        assert!(layout.valid());
        assert_eq!(layout.protocol(), 5);
        Ok(())
    }

    #[test]
    fn validates_card_counts_ids_and_rectangles_for_each_orientation() {
        let mut layout = Layout::default();
        let make_cards = |prefix: &str, count| {
            (0..count)
                .map(|i| {
                    let mut card = Layout::default().cards.remove(0);
                    card.id = format!("{prefix}-{i}");
                    card
                })
                .collect::<Vec<_>>()
        };
        layout.cards = make_cards("portrait", 12);
        layout.landscape = Some(make_cards("landscape", 12));
        assert!(layout.valid());
        let portrait_id = layout.cards[0].id.clone();
        layout.landscape.as_mut().unwrap()[0].id = portrait_id;
        assert!(!layout.valid());
        layout.landscape = Some(make_cards("landscape", 13));
        assert!(!layout.valid());
        layout.landscape = Some(vec![]);
        assert!(!layout.valid());

        let mut cards = make_cards("landscape", 2);
        let rect = Rect {
            x: 516,
            y: 850,
            w: 484,
            h: 150,
        };
        cards[0].rect = Some(rect);
        layout.landscape = Some(cards.clone());
        assert!(!layout.valid());
        for invalid in [
            Rect { y: 851, ..rect },
            Rect { w: 149, ..rect },
            Rect { x: 65535, ..rect },
        ] {
            cards[1].rect = Some(invalid);
            layout.landscape = Some(cards.clone());
            assert!(!layout.valid());
        }
        cards[1].rect = Some(rect);
        layout.landscape = Some(cards);
        assert!(layout.valid());
    }

    #[test]
    fn new_fields_accept_only_card_arrays_and_integer_rectangles() -> Result<()> {
        let mut wire = serde_json::to_value(Layout::default())?;
        for rect in [
            json!(null),
            json!({"x": 1.5, "y":0, "w":250,"h":250}),
            json!({"x":-1,"y":0,"w":250,"h":250}),
        ] {
            wire["cards"][0]["rect"] = rect;
            assert!(serde_json::from_value::<Layout>(wire.clone()).is_err());
        }
        wire["cards"][0].as_object_mut().unwrap().remove("rect");
        wire["landscape"] = json!(null);
        assert!(serde_json::from_value::<Layout>(wire).is_err());
        Ok(())
    }

    #[test]
    fn history_and_identity() -> Result<()> {
        let dir = std::env::temp_dir().join(format!("phonebox-test-{}", crate::random()?));
        let mut p = Profile::open(&dir)?;
        for i in 2..=14 {
            p.layout.version = i;
            publish(&mut p.db, &p.layout)?;
        }
        assert_eq!(
            p.db.query_row("SELECT count(*) FROM publications", [], |r| r
                .get::<_, i32>(0))?,
            10
        );
        let cert = p.cert.clone();
        drop(p);
        let p = Profile::open(&dir)?;
        assert_eq!(p.cert, cert);
        assert_eq!(p.layout.version, 14);
        drop(p);
        std::fs::remove_file(dir.join("profile.db"))?;
        std::fs::remove_dir(dir)?;
        Ok(())
    }
}
