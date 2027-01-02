use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Default, Clone, Serialize, Deserialize)]
pub struct Device {
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub original: crate::usb::power::Original,
    #[serde(skip)]
    pub power: Option<bool>,
    pub pinned: bool,
    pub home: bool,
}

impl Device {
    fn status(&self) -> serde_json::Value {
        serde_json::json!({
            "pinned": self.pinned, "home": self.home, "power": self.power,
            "screensaver": self.original.screensaver(), "charging": self.original.charging()
        })
    }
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

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Preferences {
    pin: bool,
    home: bool,
    power: bool,
}

impl Behavior {
    pub fn preferences(&self) -> Preferences {
        Preferences {
            pin: self.pin,
            home: self.home,
            power: self.power,
        }
    }

    pub fn with_preferences(&self, prefs: Preferences) -> Self {
        Self {
            pin: prefs.pin,
            home: prefs.home,
            power: prefs.power,
            review: true,
            ..self.clone()
        }
    }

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
        let previous: Vec<_> = self.devices.iter()
            .filter(|(id, d)| Some(*id) != self.current.as_ref() &&
                (d.pinned || d.home || !d.original.is_empty()))
            .map(|(id, d)| serde_json::json!({
                "label":format!("{} · {}", d.model.as_deref().unwrap_or("Android"), id.chars().take(8).collect::<String>()),
                "actual":d.status()
            })).collect();
        serde_json::json!({
            "pin":self.pin,"home":self.home,"power":self.power,"review":self.review,
            "available":self.commands.is_some(),"actual":self.device().map(Device::status),
            "previous":previous,"error":self.error
        })
    }
}
