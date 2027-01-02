use anyhow::{ensure, Result};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    path::Path,
    ptr::{null, null_mut},
};
use windows_sys::Win32::{Foundation::LocalFree, Security::Cryptography::*};

#[derive(Clone, Default, Serialize, Deserialize, Debug, PartialEq)]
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

mod navigation;
mod navigation_cards;
mod page_appearance;
mod page_canvas;
pub mod resources;
pub mod widgets;
use navigation::DashboardNavigation;
use navigation_cards::{NavigationButton, NAVIGATION_METRIC};
use page_appearance::{DashboardWorkspace, PageAppearance};
use page_canvas::PageCanvas;

pub const MAX_LAYOUT_BYTES: usize = 1024 * 1024;
const MAX_PAGES: usize = 32;
const MAX_CARDS: usize = 12;

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct Layout {
    pub version: u64,
    #[serde(default, skip_serializing_if = "crate::schedule::Settings::is_default")]
    pub monitoring: crate::schedule::Settings,
    #[serde(default, skip_serializing_if = "Orientation::is_auto")]
    pub orientation: Orientation,
    pub dashboards: Dashboards,
}

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct Dashboards {
    pub portrait: Dashboard,
    pub landscape: Dashboard,
}

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct Dashboard {
    pub pages: Vec<Page>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    workspace: Option<DashboardWorkspace>,
    #[serde(default, skip_serializing_if = "DashboardRotation::is_default")]
    pub rotation: DashboardRotation,
    #[serde(default, skip_serializing_if = "DashboardNavigation::is_default")]
    navigation: DashboardNavigation,
    #[serde(default, skip_serializing_if = "DashboardTransition::is_default")]
    transition: DashboardTransition,
}

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct Page {
    pub id: String,
    pub name: String,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub canvas: Option<PageCanvas>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    appearance: Option<PageAppearance>,
    #[serde(
        default,
        rename = "responsiveOrder",
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub responsive_order: Option<Vec<String>>,
    pub cards: Vec<Card>,
    #[serde(default, skip_serializing_if = "PageRotation::is_default")]
    pub rotation: PageRotation,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct DashboardRotation {
    pub enabled: bool,
    #[serde(
        default = "default_interaction_pause_seconds",
        skip_serializing_if = "is_default_interaction_pause"
    )]
    pub interaction_pause_seconds: u16,
}

fn default_interaction_pause_seconds() -> u16 {
    60
}

fn is_default_interaction_pause(seconds: &u16) -> bool {
    *seconds == default_interaction_pause_seconds()
}

impl Default for DashboardRotation {
    fn default() -> Self {
        Self {
            enabled: false,
            interaction_pause_seconds: default_interaction_pause_seconds(),
        }
    }
}

impl DashboardRotation {
    fn is_default(&self) -> bool {
        *self == Self::default()
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
enum TransitionEffect {
    Fade,
    Slide,
    None,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct DashboardTransition {
    effect: TransitionEffect,
    duration_ms: u16,
}

impl Default for DashboardTransition {
    fn default() -> Self {
        Self {
            effect: TransitionEffect::Fade,
            duration_ms: 300,
        }
    }
}

impl DashboardTransition {
    fn is_default(&self) -> bool {
        *self == Self::default()
    }

    fn valid(&self) -> bool {
        (100..=2000).contains(&self.duration_ms)
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PageRotation {
    pub included: bool,
    pub duration_seconds: u16,
}

impl Default for PageRotation {
    fn default() -> Self {
        Self {
            included: true,
            duration_seconds: 15,
        }
    }
}

impl PageRotation {
    fn is_default(&self) -> bool {
        *self == Self::default()
    }
}

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub(crate) struct LegacyLayout {
    version: u64,
    #[serde(default, skip_serializing_if = "crate::schedule::Settings::is_default")]
    monitoring: crate::schedule::Settings,
    #[serde(default, skip_serializing_if = "Orientation::is_auto")]
    orientation: Orientation,
    cards: Vec<Card>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    landscape: Option<Vec<Card>>,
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
    fn valid(self, has_canvas: bool) -> bool {
        let minimum = if has_canvas { 1 } else { 150 };
        (minimum..=1000).contains(&self.w)
            && (minimum..=1000).contains(&self.h)
            && self.x <= 1000 - self.w
            && self.y <= 1000 - self.h
    }
}

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct Card {
    pub id: String,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub(crate) widget: Option<widgets::Widget>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    overrides: Option<widgets::Overrides>,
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
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    navigation: Option<NavigationButton>,
}

fn present<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(deserializer).map(Some)
}

impl Default for LegacyLayout {
    fn default() -> Self {
        let cards = [
            ("cpu", "Процессор", "#70e3ba"),
            ("ram", "Память", "#a9a3fa"),
        ]
        .into_iter()
        .map(|(metric, label, color)| Card {
            id: metric.into(),
            widget: None,
            overrides: None,
            chart: false,
            label: label.into(),
            metric: metric.into(),
            parts: None,
            process: None,
            color: color.into(),
            bar: true,
            rect: None,
            navigation: None,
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
    pub fn is_monitored(&self) -> bool {
        !self.metric.starts_with("media.") && !self.is_navigation() && !self.is_discord()
    }

    pub fn is_discord(&self) -> bool {
        self.metric.starts_with("discord.")
    }

    pub fn is_navigation(&self) -> bool {
        self.metric == NAVIGATION_METRIC
    }

    fn valid_navigation(&self, pages: &[Page]) -> bool {
        if self
            .widget
            .as_ref()
            .is_some_and(|widget| !widget.valid_pages(pages))
        {
            return false;
        }
        match &self.navigation {
            Some(button) => self.is_navigation() && !self.bar && button.valid(pages),
            None => !self.is_navigation(),
        }
    }

    pub fn sources(&self) -> Vec<(String, bool)> {
        if let Some(widget) = &self.widget {
            return widget.sources(self.overrides.as_ref());
        }
        if !self.is_monitored() {
            return vec![];
        }
        let key = match &self.process {
            Some(name) => format!("process.watch:{name}"),
            None => self.metric.clone(),
        };
        vec![(key, self.chart)]
    }
}
impl Default for Layout {
    fn default() -> Self {
        Self::from_legacy(LegacyLayout::default())
    }
}

impl Dashboard {
    fn overview(id: &str, cards: Vec<Card>) -> Self {
        Self {
            pages: vec![Page {
                id: id.into(),
                name: "Обзор".into(),
                canvas: None,
                appearance: None,
                responsive_order: None,
                cards,
                rotation: PageRotation::default(),
            }],
            workspace: None,
            rotation: DashboardRotation::default(),
            navigation: DashboardNavigation::default(),
            transition: DashboardTransition::default(),
        }
    }
}

impl Layout {
    // Only temporary Live Preview snapshots carry a direction after 0.8.
    pub fn take_legacy_rotation(&mut self) -> Orientation {
        std::mem::take(&mut self.orientation)
    }

    fn from_legacy(legacy: LegacyLayout) -> Self {
        let landscape = legacy.landscape.clone().unwrap_or_else(|| {
            let ids: HashSet<_> = legacy.cards.iter().map(|card| card.id.as_str()).collect();
            let mut copies = (1..)
                .map(|index| format!("wide-{index}"))
                .filter(|id| !ids.contains(id.as_str()));
            legacy
                .cards
                .iter()
                .cloned()
                .map(|mut card| {
                    card.id = copies.next().unwrap();
                    card
                })
                .collect()
        });
        Self {
            version: legacy.version,
            monitoring: legacy.monitoring,
            orientation: legacy.orientation,
            dashboards: Dashboards {
                portrait: Dashboard::overview("portrait", legacy.cards),
                landscape: Dashboard::overview("landscape", landscape),
            },
        }
    }

    fn from_storage(data: &str) -> Result<Self> {
        match serde_json::from_str::<Self>(data) {
            Ok(layout) => Ok(layout),
            Err(_) => {
                let legacy = serde_json::from_str::<LegacyLayout>(data)?;
                ensure!(
                    !legacy.cards.is_empty()
                        && !legacy
                            .cards
                            .iter()
                            .chain(legacy.landscape.iter().flatten())
                            .any(Card::is_navigation)
                        && legacy
                            .landscape
                            .as_ref()
                            .is_none_or(|cards| !cards.is_empty()),
                    "Повреждён макет в профиле"
                );
                Ok(Self::from_legacy(legacy))
            }
        }
    }

    // Only remove known 0.6 cards. Unknown IDs must still fail validation.
    fn migrate_cards(&mut self) -> bool {
        let mut changed = false;
        for dashboard in [
            &mut self.dashboards.portrait,
            &mut self.dashboards.landscape,
        ] {
            for page in &mut dashboard.pages {
                page.cards.retain(|card| {
                    let retired = matches!(
                        card.metric.as_str(),
                        "media.spectrum"
                            | "discord.controls"
                            | "discord.channel"
                            | "discord.members"
                            | "discord.profile"
                            | "discord.connection"
                            | "discord.volume"
                            | "discord.mute"
                            | "discord.deaf"
                            | "discord.disconnect"
                    ) || crate::catalog::sensor(&card.metric)
                        .is_some_and(|d| !d.quick_add());
                    if retired {
                        changed = true;
                        if let Some(order) = &mut page.responsive_order {
                            order.retain(|id| id != &card.id);
                        }
                    }
                    !retired
                });
            }
        }
        changed
    }

    fn dashboards(&self) -> [&Dashboard; 2] {
        [&self.dashboards.portrait, &self.dashboards.landscape]
    }

    pub fn all_cards(&self) -> impl Iterator<Item = &Card> {
        self.dashboards()
            .into_iter()
            .flat_map(|dashboard| &dashboard.pages)
            .flat_map(|page| &page.cards)
    }

    pub fn has(&self, metric: &str) -> bool {
        self.all_cards().any(|c| c.metric == metric)
    }
    pub fn selected(&self) -> std::collections::BTreeSet<String> {
        self.all_cards()
            .flat_map(Card::sources)
            .map(|(key, _)| key)
            .collect()
    }
    pub fn valid(&self) -> bool {
        let mut card_ids = HashSet::new();
        let mut page_ids = HashSet::new();
        (1..=9_007_199_254_740_991).contains(&self.version)
            && self.monitoring.valid()
            && self.dashboards().into_iter().all(|dashboard| {
                (1..=MAX_PAGES).contains(&dashboard.pages.len())
                    && dashboard.rotation.interaction_pause_seconds <= 3600
                    && dashboard.transition.valid()
                    && dashboard
                        .workspace
                        .as_ref()
                        .is_none_or(DashboardWorkspace::valid)
                    && dashboard.pages.iter().all(|page| {
                        valid_id(&page.id)
                            && page_ids.insert(&page.id)
                            && !page.name.trim().is_empty()
                            && page.name.chars().count() <= 64
                            && !page.name.chars().any(char::is_control)
                            && page.canvas.as_ref().is_none_or(PageCanvas::valid)
                            && page.appearance.as_ref().is_none_or(PageAppearance::valid)
                            && (1..=3600).contains(&page.rotation.duration_seconds)
                            && page.cards.len() <= MAX_CARDS
                            && page.responsive_order.as_ref().is_none_or(|order| {
                                page_canvas::valid_responsive_order(&page.cards, order)
                            })
                            && page.cards.iter().all(|card| {
                                card.rect.is_some() == page.cards[0].rect.is_some()
                                    && card
                                        .rect
                                        .is_none_or(|rect| rect.valid(page.canvas.is_some()))
                                    && card.valid_navigation(&dashboard.pages)
                            })
                    })
            })
            && self.all_cards().all(|c| {
                valid_id(&c.id)
                    && card_ids.insert(&c.id)
                    && !c.label.trim().is_empty()
                    && c.label.chars().count() <= 32
                    && !c.label.chars().any(char::is_control)
                    && match &c.widget {
                        Some(widget) => {
                            c.metric == "widget" && !c.bar && widget.valid(c.overrides.as_ref())
                        }
                        None => {
                            c.overrides.is_none()
                                && (c.is_navigation()
                                    || crate::catalog::all()
                                        .any(|item| item.id == c.metric && item.quick_add()))
                        }
                    }
                    && crate::discord_panel::valid_parts(c)
                    && (!c.chart
                        || crate::catalog::sensor(&c.metric).is_some_and(|d| d.intervals()[1] > 0))
                    && match (&c.process, c.metric.as_str()) {
                        (Some(name), "process.watch") => valid_process(name),
                        (None, "process.watch") | (Some(_), _) => false,
                        _ => true,
                    }
                    && valid_color(&c.color)
            })
    }
}

fn valid_process(name: &str) -> bool {
    !name.trim().is_empty()
        && name.trim() == name
        && name.chars().count() <= 80
        && !name
            .chars()
            .any(|ch| ch.is_control() || r#"<>:"/\|?*"#.contains(ch))
}

fn valid_color(color: &str) -> bool {
    color
        .strip_prefix('#')
        .is_some_and(|digits| digits.len() == 6 && digits.bytes().all(|v| v.is_ascii_hexdigit()))
}

fn valid_id(id: &str) -> bool {
    (1..=47).contains(&id.len())
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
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
    pub migration_notice: bool,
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
        if !db.column_exists(None, "publications", "published_at")? {
            db.execute(
                "ALTER TABLE publications ADD COLUMN published_at INTEGER",
                [],
            )?;
        }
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
        let mut layout = match last {
            Some(data) => Layout::from_storage(&data)?,
            None => {
                let l = Layout::default();
                publish(&mut db, &l)?;
                l
            }
        };
        crate::panel_settings::PanelSettings::migrate(&db, layout.take_legacy_rotation())?;
        let had_spectrum = layout.has("media.spectrum");
        let changed = layout.migrate_cards();
        ensure!(layout.valid(), "Повреждён макет в профиле");
        if changed {
            let tx = db.transaction()?;
            ensure!(
                tx.execute(
                    "UPDATE publications SET layout=?1 WHERE version=?2",
                    rusqlite::params![serde_json::to_string(&layout)?, layout.version]
                )? == 1
            );
            if had_spectrum {
                tx.execute(
                    "INSERT OR REPLACE INTO kv VALUES ('migrationNotice', 1)",
                    [],
                )?;
            }
            tx.commit()?;
        }
        let _ = resources::collect(&db, &folder.join("resources"));
        let migration_notice = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM kv WHERE name='migrationNotice')",
            [],
            |r| r.get(0),
        )?;
        Ok(Self {
            migration_notice,
            db,
            layout,
            cert,
            key,
            paired,
        })
    }
}
pub fn history(db: &Connection) -> Result<Vec<serde_json::Value>> {
    let mut statement =
        db.prepare("SELECT version,published_at FROM publications ORDER BY version DESC LIMIT 10")?;
    let rows = statement.query_map([], |row| {
        Ok(serde_json::json!({
            "version":row.get::<_,u64>(0)?, "publishedAt":row.get::<_,Option<u64>>(1)?
        }))
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub fn snapshot(db: &Connection, version: u64) -> Result<Option<Layout>> {
    let data: Option<String> = db
        .query_row(
            "SELECT layout FROM publications WHERE version=?1",
            [version],
            |row| row.get(0),
        )
        .optional()?;
    data.map(|data| {
        let mut layout = Layout::from_storage(&data)?;
        layout.migrate_cards();
        layout.take_legacy_rotation();
        ensure!(layout.valid());
        Ok(layout)
    })
    .transpose()
}

pub fn publish(db: &mut Connection, layout: &Layout) -> Result<()> {
    ensure!(layout.valid());
    let tx = db.transaction()?;
    tx.execute(
        "INSERT INTO publications(version,layout,published_at) VALUES(?1,?2,unixepoch())",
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
    fn upgrade_removes_retired_cards_without_changing_pages_or_responsive_order() -> Result<()> {
        let dir = std::env::temp_dir().join(format!("phoneboard-upgrade-{}", crate::random()?));
        let profile = Profile::open(&dir)?;
        let mut old = json!(Layout::default());
        old["version"] = json!(2);
        let mut expected = old.clone();
        for view in ["portrait", "landscape"] {
            let dashboard = &mut old["dashboards"][view];
            let cards = dashboard["pages"][0]["cards"].as_array_mut().unwrap();
            let first = cards[0]["id"].clone();
            let second = cards[1]["id"].clone();
            let mut retired = cards[0].clone();
            retired["id"] = json!(format!("{view}-old"));
            retired["metric"] = json!("cpu.model");
            cards.insert(1, retired.clone());
            dashboard["pages"][0]["responsiveOrder"] = json!([second, retired["id"], first]);
            expected["dashboards"][view]["pages"][0]["responsiveOrder"] = json!([second, first]);
            retired["metric"] = json!("media.spectrum");
            retired["id"] = json!(format!("{view}-audio"));
            let mut page = json!({"id":format!("{view}-music"),"name":"Музыка","cards":[],
                "responsiveOrder":[],"rotation":{"included":false,"durationSeconds":20}});
            expected["dashboards"][view]["pages"]
                .as_array_mut()
                .unwrap()
                .push(page.clone());
            page["cards"] = json!([retired]);
            page["responsiveOrder"] = json!([retired["id"]]);
            dashboard["pages"].as_array_mut().unwrap().push(page);
        }
        profile.db.execute(
            "INSERT INTO publications(version,layout) VALUES (2, ?1)",
            [old.to_string()],
        )?;
        drop(profile);
        let upgraded = Profile::open(&dir)?;
        assert_eq!(json!(upgraded.layout), expected);
        drop(upgraded);
        std::fs::remove_dir_all(dir)?;
        Ok(())
    }

    #[test]
    fn navigation_publication_round_trips_and_rejects_invalid_target_atomically() -> Result<()> {
        let mut database = Connection::open_in_memory()?;
        database.execute(
            "CREATE TABLE publications(version INTEGER PRIMARY KEY, layout TEXT NOT NULL, published_at INTEGER)",
            [],
        )?;
        let previous = Layout::default();
        publish(&mut database, &previous)?;
        let mut wire = json!(previous);
        wire["version"] = json!(2);
        wire["dashboards"]["portrait"]["pages"]
            .as_array_mut()
            .unwrap()
            .push(json!({"id":"network","name":"Сеть","cards":[]}));
        wire["dashboards"]["portrait"]["pages"][0]["cards"][0] = json!({
            "id": "network-button", "label": "Сеть", "metric": "navigation.button",
            "color": "#78cffe", "bar": false,
            "navigation": {"action":"page","icon":"arrowRight","size":"medium","targetPageId":"network"}
        });
        for target in ["landscape", "missing"] {
            let mut bad_wire = wire.clone();
            bad_wire["dashboards"]["portrait"]["pages"][0]["cards"][0]["navigation"]
                ["targetPageId"] = json!(target);
            let candidate: Layout = serde_json::from_value(bad_wire)?;
            assert!(publish(&mut database, &candidate).is_err());
        }
        let version: u64 =
            database.query_row("SELECT MAX(version) FROM publications", [], |row| {
                row.get(0)
            })?;
        assert_eq!(version, previous.version);
        let layout: Layout = serde_json::from_value(wire.clone())?;
        publish(&mut database, &layout)?;
        let stored: String = database.query_row(
            "SELECT layout FROM publications WHERE version = 2",
            [],
            |row| row.get(0),
        )?;
        let restored = Layout::from_storage(&stored)?;
        assert_eq!(json!(restored), wire);
        assert!(!restored.selected().contains("navigation.button"));
        Ok(())
    }

    #[test]
    fn reject_bad_layouts() {
        let mut layout = Layout::default();
        assert!(layout.valid());
        let cards = &mut layout.dashboards.portrait.pages[0].cards;
        cards.push(cards[0].clone());
        assert!(!layout.valid());
        let cards = &mut layout.dashboards.portrait.pages[0].cards;
        cards.pop();
        cards[1].metric = "bogus".into();
        assert!(!layout.valid());
        let cards = &mut layout.dashboards.portrait.pages[0].cards;
        cards[1].metric = "cpu".into();
        cards[1].color = "red".into();
        assert!(!layout.valid());
    }

    #[test]
    fn legacy_layout_gets_distinct_ids_in_both_orientations() -> Result<()> {
        let mut legacy = LegacyLayout::default();
        legacy.cards[1].id = "wide-1".into();
        let layout = Layout::from_storage(&serde_json::to_string(&legacy)?)?;
        let json = json!(layout);
        assert!(json.get("cards").is_none());
        assert_eq!(
            json["dashboards"]["landscape"]["pages"][0]["cards"][0]["id"],
            "wide-2"
        );
        let publication: Layout = serde_json::from_value(json)?;
        assert!(publication.valid());
        Ok(())
    }

    #[test]
    fn migrated_discord_layout_preserves_sections() -> Result<()> {
        let mut legacy = LegacyLayout::default();
        legacy.version = 3;
        legacy.cards[0].metric = "discord.voice".into();
        let parts = vec![
            crate::discord_panel::Part::Members,
            crate::discord_panel::Part::Volume,
        ];
        legacy.cards[0].parts = Some(parts.clone());
        let layout = Layout::from_storage(&serde_json::to_string(&legacy)?)?;
        assert!(layout.valid());
        let wire = json!(layout);
        assert!(wire.get("cards").is_none());
        let publication: Layout = serde_json::from_value(wire)?;
        assert!(publication.valid());
        for dashboard in publication.dashboards() {
            assert_eq!(dashboard.pages[0].cards[0].parts.as_ref(), Some(&parts));
        }
        Ok(())
    }

    #[test]
    fn validates_card_rectangles_independently_per_page() {
        let mut layout = Layout::default();
        let rect = Rect {
            x: 516,
            y: 850,
            w: 484,
            h: 150,
        };
        layout.dashboards.landscape.pages[0]
            .cards
            .iter_mut()
            .for_each(|card| card.rect = Some(rect));
        assert!(layout.valid());
        for invalid in [
            Rect { y: 851, ..rect },
            Rect { w: 149, ..rect },
            Rect { x: 65535, ..rect },
        ] {
            layout.dashboards.landscape.pages[0].cards[1].rect = Some(invalid);
            assert!(!layout.valid());
        }
        layout.dashboards.landscape.pages[0].cards[1].rect = None;
        assert!(!layout.valid());
    }

    #[test]
    fn layout_storage_validates_the_wire_shape_and_integer_rectangles() -> Result<()> {
        let mut wire = serde_json::to_value(Layout::default())?;
        for rect in [
            json!(null),
            json!({"x": 1.5, "y":0, "w":250,"h":250}),
            json!({"x":-1,"y":0,"w":250,"h":250}),
        ] {
            wire["dashboards"]["portrait"]["pages"][0]["cards"][0]["rect"] = rect;
            assert!(serde_json::from_value::<Layout>(wire.clone()).is_err());
        }
        Ok(())
    }

    #[test]
    fn navigation_survives_publishing_and_rejects_invalid_settings() -> Result<()> {
        let dir = std::env::temp_dir().join(format!("phoneboard-navigation-{}", crate::random()?));
        let mut profile = Profile::open(&dir)?;
        let mut wire = json!(profile.layout);
        assert!(wire["dashboards"]["portrait"].get("navigation").is_none());
        wire["version"] = json!(2);
        let navigation = json!({
            "indicator": "names", "position": "top", "visibility": "autoHide",
            "placement": "separate", "showArrows": true, "showCountdown": true
        });
        wire["dashboards"]["portrait"]["navigation"] = navigation.clone();
        let publication = serde_json::from_value(wire.clone())?;
        publish(&mut profile.db, &publication)?;
        drop(profile);

        let profile = Profile::open(&dir)?;
        let restored = json!(profile.layout);
        drop(profile);
        std::fs::remove_file(dir.join("profile.db"))?;
        std::fs::remove_dir(dir)?;
        assert_eq!(restored, wire);

        for (key, value) in [
            ("indicator", json!("labels")),
            ("position", json!("left")),
            ("visibility", json!("sometimes")),
            ("placement", json!("float")),
            ("showArrows", json!(1)),
            ("showCountdown", json!("true")),
            ("unknown", json!(false)),
        ] {
            wire["dashboards"]["landscape"]["navigation"] = navigation.clone();
            wire["dashboards"]["landscape"]["navigation"][key] = value;
            assert!(serde_json::from_value::<Layout>(wire.clone()).is_err());
        }
        for invalid in [json!(null), json!({})] {
            wire["dashboards"]["landscape"]["navigation"] = invalid;
            assert!(serde_json::from_value::<Layout>(wire.clone()).is_err());
        }
        Ok(())
    }

    #[test]
    fn rotation_survives_reopening_a_published_layout() -> Result<()> {
        let dir = std::env::temp_dir().join(format!("phoneboard-rotation-{}", crate::random()?));
        let mut profile = Profile::open(&dir)?;
        let mut wire = json!(profile.layout);
        wire["version"] = json!(2);
        wire["dashboards"]["portrait"]["rotation"] =
            json!({"enabled": true, "interactionPauseSeconds": 0});
        wire["dashboards"]["landscape"]["rotation"] =
            json!({"enabled": false, "interactionPauseSeconds": 3600});
        wire["dashboards"]["portrait"]["pages"][0]["rotation"] =
            json!({"included": false, "durationSeconds": 1});
        wire["dashboards"]["landscape"]["pages"][0]["rotation"] =
            json!({"included": true, "durationSeconds": 3600});
        let publication: Layout = serde_json::from_value(wire.clone())?;
        publish(&mut profile.db, &publication)?;
        drop(profile);

        let profile = Profile::open(&dir)?;
        let restored = json!(profile.layout);
        drop(profile);
        std::fs::remove_file(dir.join("profile.db"))?;
        std::fs::remove_dir(dir)?;
        assert_eq!(restored, wire);
        Ok(())
    }

    #[test]
    fn rotation_rejects_invalid_durations_and_enablement() {
        let mut wire = json!(Layout::default());
        for duration in [
            json!(0),
            json!(3601),
            json!(-1),
            json!(1.5),
            json!("15"),
            json!(null),
        ] {
            wire["dashboards"]["portrait"]["pages"][0]["rotation"] =
                json!({"included": true, "durationSeconds": duration});
            assert!(
                !serde_json::from_value::<Layout>(wire.clone()).is_ok_and(|layout| layout.valid())
            );
        }
        let mut wire = json!(Layout::default());
        for rotation in [json!(null), json!({}), json!({"enabled": "true"})] {
            wire["dashboards"]["portrait"]["rotation"] = rotation;
            assert!(serde_json::from_value::<Layout>(wire.clone()).is_err());
        }
    }

    #[test]
    fn interaction_pause_defaults_for_existing_layouts_and_rejects_invalid_values() {
        let mut wire = json!(Layout::default());
        wire["dashboards"]["portrait"]["rotation"] = json!({"enabled": true});
        let layout: Layout = serde_json::from_value(wire.clone()).unwrap();
        assert_eq!(
            layout
                .dashboards
                .portrait
                .rotation
                .interaction_pause_seconds,
            60
        );
        assert_eq!(
            layout
                .dashboards
                .landscape
                .rotation
                .interaction_pause_seconds,
            60
        );
        assert_eq!(json!(layout), wire);
        for pause in [json!(-1), json!(3601), json!(1.5), json!("60"), json!(null)] {
            wire["dashboards"]["portrait"]["rotation"]["interactionPauseSeconds"] = pause;
            assert!(
                !serde_json::from_value::<Layout>(wire.clone()).is_ok_and(|layout| layout.valid())
            );
        }
    }

    #[test]
    fn transition_settings_survive_the_panel_publication() -> Result<()> {
        let mut wire = json!(Layout::default());
        wire["dashboards"]["portrait"]["transition"] =
            json!({"effect": "slide", "durationMs": 100});
        wire["dashboards"]["landscape"]["transition"] =
            json!({"effect": "none", "durationMs": 2000});
        let publication: Layout = serde_json::from_value(wire.clone())?;
        assert!(publication.valid());
        assert_eq!(json!(publication), wire);
        Ok(())
    }

    #[test]
    fn rejects_invalid_transition_settings() {
        let mut wire = json!(Layout::default());
        for transition in [
            json!(null),
            json!({"effect": "unknown", "durationMs": 300}),
            json!({"effect": "fade", "durationMs": 99}),
            json!({"effect": "slide", "durationMs": 2001}),
            json!({"effect": "none", "durationMs": "300"}),
        ] {
            wire["dashboards"]["portrait"]["transition"] = transition;
            assert!(
                !serde_json::from_value::<Layout>(wire.clone()).is_ok_and(|layout| layout.valid())
            );
        }
    }

    #[test]
    fn history_and_identity() -> Result<()> {
        let dir = std::env::temp_dir().join(format!("phoneboard-test-{}", crate::random()?));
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
