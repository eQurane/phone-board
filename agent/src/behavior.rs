use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Default, Clone, Serialize, Deserialize)]
pub struct Device {
    #[serde(default)]
    pub original: crate::usb::power::Original,
    #[serde(skip)]
    pub power: Option<bool>,
    pub pinned: bool,
    pub home: bool,
}

#[derive(Default, Clone, Serialize, Deserialize)]
pub struct Behavior {
    #[serde(default)]
    pub power: bool,
    pub pin: bool,
    pub home: bool,
    pub review: bool,
    pub current: Option<String>,
    pub devices: BTreeMap<String, Device>,
    #[serde(skip)]
    pub error: Option<String>,
    #[serde(skip)]
    pub commands: Option<tokio::sync::mpsc::Sender<String>>,
}

impl Behavior {
    pub fn load(db: &Connection) -> anyhow::Result<Self> {
        let raw: Option<String> = db
            .query_row("SELECT data FROM kv WHERE name='behavior'", [], |row| {
                row.get(0)
            })
            .optional()?;
        Ok(raw
            .map(|v| serde_json::from_str(&v))
            .transpose()?
            .unwrap_or_default())
    }

    pub fn save(&self, db: &Connection) -> anyhow::Result<()> {
        db.execute(
            "INSERT OR REPLACE INTO kv VALUES ('behavior',?1)",
            [serde_json::to_string(self)?],
        )?;
        Ok(())
    }

    pub fn device(&self) -> Option<&Device> {
        self.devices.get(self.current.as_ref()?)
    }

    pub fn state(&self) -> serde_json::Value {
        serde_json::json!({"pin":self.pin,"home":self.home,"power":self.power,"review":self.review,
            "available":self.commands.is_some(),"actual":self.device().map(|d|serde_json::json!({
                "pinned":d.pinned,"home":d.home,"power":d.power,
                "screensaver":d.original.0[0].is_some(),"charging":d.original.0[1].is_some()
            })),"error":self.error})
    }
}
