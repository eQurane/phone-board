use super::resources::{mime, Resource};
use super::{valid_color, valid_id, valid_process};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

pub type Overrides = std::collections::BTreeMap<String, Value>;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Threshold {
    at: f64,
    color: String,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Library {
    pub revision: u64,
    pub widgets: Vec<Widget>,
    favorites: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub resources: Vec<Resource>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Widget {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    folder: Option<String>,
    width: u16,
    height: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    mode: Option<String>,
    layers: Vec<Layer>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Layer {
    id: String,
    kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub action: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    target_page_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub app: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub step: Option<u8>,
    x: i32,
    y: i32,
    w: u16,
    h: u16,
    color: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    text: Option<String>,
    open: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    source: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    unit: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    precision: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    prefix: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    fallback: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    thresholds: Option<Vec<Threshold>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    font: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    resource: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    max: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    parent: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    hidden: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    locked: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    rotation: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    opacity: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    radius: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    background: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    clip: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    width_mode: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    height_mode: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    min_w: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    max_w: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    min_h: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    max_h: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    padding_top: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    padding_right: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    padding_bottom: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    padding_left: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    gap: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    align_x: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    align_y: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    wrap: Option<bool>,
}

fn label(name: &str) -> bool {
    !name.trim().is_empty() && name.chars().count() <= 32 && !name.chars().any(char::is_control)
}

fn valid_source(key: &str, kind: &str) -> bool {
    if let Some(format) = key.strip_prefix("pc.clock:") {
        return kind == "value" && matches!(format, "date" | "dm" | "time" | "hm");
    }
    if let Some(name) = key.strip_prefix("process.watch:") {
        return valid_process(name.strip_suffix(":ram").unwrap_or(name));
    }
    if let Some((metric, row)) = key.split_once(':') {
        return matches!(metric, "processes.cpu" | "processes.ram")
            && row.split_once(':').is_some_and(|(rank, part)| {
                matches!(rank, "1" | "2" | "3" | "4" | "5")
                    && (part == "value" || (part == "name" && kind == "value"))
            });
    }
    key != "process.watch"
        && crate::catalog::sensor(key).is_some_and(|d| kind != "chart" || d.intervals()[1] > 0)
}

impl Layer {
    fn valid_control(&self) -> bool {
        let action = self.action.as_deref();
        let button = matches!(
            action,
            Some(
                "page"
                    | "next"
                    | "previous"
                    | "togglePin"
                    | "play"
                    | "pause"
                    | "lockComputer"
                    | "playPause"
                    | "nextTrack"
                    | "previousTrack"
                    | "volumeUp"
                    | "volumeDown"
                    | "mute"
                    | "unmute"
                    | "discordMute"
                    | "discordDeaf"
                    | "disconnect"
            )
        );
        (if self.kind == "button" {
            button
        } else {
            action.is_none()
        }) && (if action == Some("page") {
            self.target_page_id.as_deref().is_some_and(super::valid_id)
        } else {
            self.target_page_id.is_none()
        }) && self.step.is_none_or(|step| {
            matches!(action, Some("volumeUp" | "volumeDown")) && (1..=100).contains(&step)
        }) && self.app.as_deref().is_none_or(|name| {
            self.mixer()
                && valid_process(name)
                && name.len() > 4
                && name.to_ascii_lowercase().ends_with(".exe")
        })
    }

    pub fn mixer(&self) -> bool {
        matches!(self.kind.as_str(), "volume" | "sound")
            || matches!(
                self.action.as_deref(),
                Some("volumeUp" | "volumeDown" | "mute" | "unmute")
            )
    }

    pub fn player(&self) -> bool {
        matches!(
            self.kind.as_str(),
            "cover" | "track" | "artist" | "playback"
        ) || matches!(
            self.action.as_deref(),
            Some("play" | "pause" | "playPause" | "previousTrack" | "nextTrack")
        )
    }

    pub fn kind(&self) -> &str {
        &self.kind
    }

    pub fn discord(&self) -> Option<&'static str> {
        match self.action.as_deref()? {
            "discordMute" => Some("mute"),
            "discordDeaf" => Some("deaf"),
            "disconnect" => Some("disconnect"),
            _ => None,
        }
    }

    fn container(&self) -> bool {
        matches!(self.kind.as_str(), "row" | "column" | "group")
    }

    fn valid_geometry(&self) -> bool {
        let axis = |min: Option<u16>, max: Option<u16>| {
            let (min, max) = (min.unwrap_or(1), max.unwrap_or(8192));
            1 <= min && min <= max && max <= 8192
        };
        axis(self.min_w, self.max_w)
            && axis(self.min_h, self.max_h)
            && self.name.as_deref().is_none_or(label)
            && self.background.as_deref().is_none_or(valid_color)
            && self.opacity.is_none_or(|n| (0.0..=1.0).contains(&n))
            && [
                self.gap,
                self.radius,
                self.padding_top,
                self.padding_right,
                self.padding_bottom,
                self.padding_left,
            ]
            .into_iter()
            .flatten()
            .all(|n| n <= 8192)
            && [&self.width_mode, &self.height_mode]
                .into_iter()
                .flatten()
                .all(|mode| matches!(mode.as_str(), "fixed" | "hug" | "fill"))
            && [&self.align_x, &self.align_y]
                .into_iter()
                .flatten()
                .all(|align| matches!(align.as_str(), "start" | "center" | "end" | "between"))
    }

    // Validate the entire chain even if a hidden ancestor has already been found.
    fn visible(&self, layers: &HashMap<&str, &Layer>) -> Option<bool> {
        let mut current = self;
        let mut visible = self.hidden != Some(true);
        for _ in 0..64 {
            let Some(parent) = current.parent.as_deref() else {
                return Some(visible);
            };
            current = layers.get(parent).filter(|layer| layer.container())?;
            visible &= current.hidden != Some(true);
        }
        current.parent.is_none().then_some(visible)
    }

    fn valid(&self) -> bool {
        let image = matches!(self.kind.as_str(), "image" | "icon");
        if let Some(id) = &self.resource {
            let Some(format) = mime(id) else { return false };
            if !(image && format.starts_with("image/")
                || matches!(self.kind.as_str(), "text" | "value") && format.starts_with("font/"))
            {
                return false;
            }
        } else if image {
            return false;
        }
        let dynamic = match self.kind.as_str() {
            _ if image && self.open.is_empty() => false,
            "text" | "background" | "line" | "circle" | "rect" | "button" | "cover" | "track"
            | "artist" | "playback" | "volume" | "sound" => false,
            "value" | "bar" | "vertical" | "ring" | "arc" | "scale" | "chart" => true,
            _ if self.container() && self.open.is_empty() => false,
            _ => return false,
        };
        valid_color(&self.color)
            && self.valid_control()
            && self.valid_geometry()
            && self.source.is_some() == dynamic
            && self
                .source
                .as_deref()
                .is_none_or(|key| valid_source(key, &self.kind))
            && self.precision.is_none_or(|n| n <= 6)
            && self.font.is_none_or(|n| (1..=8192).contains(&n))
            && self.max.is_none_or(|n| n > 0.0)
            && self
                .thresholds
                .iter()
                .flatten()
                .all(|t| valid_color(&t.color))
            && self.open.iter().all(|key| match key.as_str() {
                "color" => true,
                "text" => self.kind == "text",
                "source" => dynamic,
                "unit" | "precision" => self.kind == "value",
                _ => false,
            })
    }
}

impl Widget {
    pub fn valid_pages(&self, pages: &[super::Page]) -> bool {
        self.layers
            .iter()
            .filter_map(|layer| layer.target_page_id.as_ref())
            .all(|id| pages.iter().any(|page| page.id == *id))
    }

    pub fn visible_layers(&self) -> impl Iterator<Item = &Layer> {
        let index = self.layer_index();
        self.layers
            .iter()
            .filter(move |layer| layer.visible(&index) == Some(true))
    }

    pub fn button(&self, id: &str) -> Option<&Layer> {
        self.visible_layers()
            .find(|layer| layer.id == id && layer.kind == "button")
    }

    pub fn all_resources(&self) -> impl Iterator<Item = &str> {
        self.layers
            .iter()
            .filter_map(|layer| layer.resource.as_deref())
    }

    pub fn visible_resources(&self) -> impl Iterator<Item = &str> {
        let index = self.layer_index();
        self.layers.iter().filter_map(move |layer| {
            let id = layer.resource.as_deref()?;
            layer.visible(&index)?.then_some(id)
        })
    }

    fn layer_index(&self) -> HashMap<&str, &Layer> {
        self.layers
            .iter()
            .map(|layer| (layer.id.as_str(), layer))
            .collect()
    }

    pub fn sources(&self, overrides: Option<&Overrides>) -> Vec<(String, bool)> {
        let layers = self.layer_index();
        self.layers
            .iter()
            .filter_map(|layer| {
                let source = layer.source.as_deref()?;
                if !layer.visible(&layers)? {
                    return None;
                }
                let key = overrides
                    .and_then(|map| map.get(&format!("{}:source", layer.id)))
                    .and_then(Value::as_str)
                    .unwrap_or(source);
                Some((key.to_owned(), layer.kind == "chart"))
            })
            .collect()
    }

    pub fn valid(&self, overrides: Option<&Overrides>) -> bool {
        let layers = self.layer_index();
        let mut keys = std::collections::HashMap::new();
        valid_id(&self.id)
            && label(&self.name)
            && self.folder.as_deref().is_none_or(label)
            && (1..=8192).contains(&self.width)
            && (1..=8192).contains(&self.height)
            && self
                .mode
                .as_deref()
                .is_none_or(|m| matches!(m, "fit" | "stretch" | "responsive"))
            && layers.len() == self.layers.len()
            && self.layers.iter().all(|layer| {
                valid_id(&layer.id)
                    && layer.visible(&layers).is_some()
                    && (1..=8192).contains(&layer.w)
                    && (1..=8192).contains(&layer.h)
                    && layer.valid()
                    && layer.open.iter().all(|key| {
                        keys.insert(format!("{}:{key}", layer.id), (key, layer))
                            .is_none()
                    })
            })
            && overrides.into_iter().flatten().all(|(key, value)| {
                keys.get(key)
                    .is_some_and(|(field, layer)| match field.as_str() {
                        "color" => value.as_str().is_some_and(valid_color),
                        "source" => value
                            .as_str()
                            .is_some_and(|key| valid_source(key, &layer.kind)),
                        "precision" => value.as_u64().is_some_and(|n| n <= 6),
                        _ => value.is_string(),
                    })
            })
    }
}

impl Library {
    pub fn remove_resource(&mut self, id: &str, replacement: Option<&str>) -> bool {
        if !self.resources.iter().any(|item| item.id == id) {
            return false;
        }
        if let Some(key) = replacement {
            if key == id
                || !self.resources.iter().any(|item| item.id == key)
                || mime(id).map(|m| m.starts_with("font/"))
                    != mime(key).map(|m| m.starts_with("font/"))
            {
                return false;
            }
        }
        for layer in self
            .widgets
            .iter_mut()
            .flat_map(|widget| &mut widget.layers)
        {
            if layer.resource.as_deref() == Some(id) {
                let Some(key) = replacement else { return false };
                layer.resource = Some(key.to_owned());
            }
        }
        self.resources.retain(|item| item.id != id);
        true
    }

    pub fn read(db: &Connection) -> Result<Self> {
        let bytes: Option<Vec<u8>> = db
            .query_row("SELECT data FROM kv WHERE name='widgets'", [], |r| r.get(0))
            .optional()?;
        Ok(match bytes {
            Some(data) => serde_json::from_slice(&data)?,
            None => Self::default(),
        })
    }

    pub fn valid(&self) -> bool {
        let mut ids = HashSet::new();
        let files: HashSet<_> = self.resources.iter().map(|r| r.id.as_str()).collect();
        self.widgets.iter().all(|widget| {
            widget.valid(None)
                && ids.insert(&widget.id)
                && widget.all_resources().all(|id| files.contains(id))
        })
    }

    pub fn save(&mut self, db: &Connection) -> Result<bool> {
        if Self::read(db)?.revision != self.revision {
            return Ok(false);
        }
        self.revision += 1;
        db.execute(
            "INSERT OR REPLACE INTO kv(name,data) VALUES ('widgets',?1)",
            [serde_json::to_vec(self)?],
        )?;
        Ok(true)
    }
}
