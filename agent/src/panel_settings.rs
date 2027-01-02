use crate::profile::Orientation;
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Settings {
    pub orientation: Orientation,
    fullscreen: bool,
    keep_on: bool,
    release_seconds: u32,
    brightness: Option<u8>,
    dim: bool,
    dim_minutes: u32,
    dim_level: u8,
    oled: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            orientation: Orientation::Auto,
            fullscreen: true,
            keep_on: true,
            release_seconds: 60,
            brightness: None,
            dim: false,
            dim_minutes: 5,
            dim_level: 10,
            oled: false,
        }
    }
}

impl Settings {
    pub fn valid(&self) -> bool {
        self.release_seconds <= 86400
            && (1..=1440).contains(&self.dim_minutes)
            && (1..=100).contains(&self.dim_level)
            && self
                .brightness
                .is_none_or(|value| (1..=100).contains(&value))
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PanelSettings {
    pub values: Settings,
    pub revision: u64,
    pub published_rotation: Option<Orientation>,
    #[serde(skip_deserializing)]
    pub applied: bool,
    #[serde(skip_deserializing)]
    pub error: Option<String>,
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EditorSettings {
    show_grid: bool,
    snap: bool,
}

impl EditorSettings {
    pub fn load(db: &Connection) -> anyhow::Result<Self> {
        let bytes: Option<Vec<u8>> = db
            .query_row("SELECT data FROM kv WHERE name='editorSettings'", [], |r| {
                r.get(0)
            })
            .optional()?;
        Ok(match bytes {
            Some(data) => serde_json::from_slice(&data)?,
            None => Self {
                show_grid: true,
                snap: true,
            },
        })
    }

    pub fn save(self, db: &Connection) -> anyhow::Result<()> {
        db.execute(
            "INSERT OR REPLACE INTO kv VALUES ('editorSettings',?1)",
            [serde_json::to_vec(&self)?],
        )?;
        Ok(())
    }
}

impl PanelSettings {
    pub fn updated(&self, values: Settings) -> Self {
        Self {
            revision: self.revision + 1,
            values,
            published_rotation: self.published_rotation.clone(),
            applied: false,
            error: None,
        }
    }

    pub fn migrate(db: &Connection, published: Orientation) -> anyhow::Result<()> {
        if !db.query_row(
            "SELECT EXISTS(SELECT 1 FROM kv WHERE name='panelSettings')",
            [],
            |r| r.get::<_, bool>(0),
        )? {
            let orientation = crate::draft::read(db)?
                .map(|s| s.legacy_rotation())
                .unwrap_or_else(|| published.clone());
            Self {
                published_rotation: (orientation != published).then_some(published),
                values: Settings {
                    orientation,
                    ..Settings::default()
                },
                revision: 1,
                applied: false,
                error: None,
            }
            .save(db)?;
        }
        Ok(())
    }

    pub fn load(db: &Connection) -> anyhow::Result<Self> {
        let bytes: Option<Vec<u8>> = db
            .query_row("SELECT data FROM kv WHERE name='panelSettings'", [], |r| {
                r.get(0)
            })
            .optional()?;
        Ok(serde_json::from_slice(
            &bytes.ok_or_else(|| anyhow::anyhow!("Нет настроек панели"))?,
        )?)
    }

    pub fn save(&self, db: &Connection) -> anyhow::Result<()> {
        db.execute(
            "INSERT OR REPLACE INTO kv VALUES ('panelSettings',?1)",
            [serde_json::to_vec(self)?],
        )?;
        Ok(())
    }
}
