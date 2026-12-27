use anyhow::{ensure, Result};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::{
    path::Path,
    ptr::{null, null_mut},
};
use windows_sys::Win32::{Foundation::LocalFree, Security::Cryptography::*};

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct Layout {
    pub version: u64,
    pub cards: Vec<Card>,
}
#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct Card {
    id: String,
    label: String,
    pub metric: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub process: Option<String>,
    color: String,
    bar: bool,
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
            label: label.into(),
            metric: metric.into(),
            process: None,
            color: color.into(),
            bar: true,
        })
        .collect();
        Self { version: 1, cards }
    }
}
impl Layout {
    pub fn needs_v2(&self) -> bool {
        self.cards
            .iter()
            .any(|card| !matches!(card.metric.as_str(), "cpu" | "ram"))
    }
    pub fn selected(&self) -> std::collections::BTreeSet<String> {
        self.cards
            .iter()
            .map(|c| match &c.process {
                Some(name) => format!("process.watch:{name}"),
                None => c.metric.clone(),
            })
            .collect()
    }
    pub fn valid(&self) -> bool {
        let mut ids = std::collections::HashSet::new();
        (1..=12).contains(&self.cards.len())
            && self.cards.iter().all(|c| {
                (1..=47).contains(&c.id.len())
                    && c.id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
                    && ids.insert(&c.id)
                    && !c.label.trim().is_empty()
                    && c.label.chars().count() <= 32
                    && !c.label.chars().any(char::is_control)
                    && crate::catalog::all().any(|item| item.id == c.metric)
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
fn dpapi(bytes: &[u8], encrypt: bool) -> Result<Vec<u8>> {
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
