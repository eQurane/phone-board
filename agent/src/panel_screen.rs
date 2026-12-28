use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Orientation {
    Portrait,
    Landscape,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Insets {
    top: u16,
    right: u16,
    bottom: u16,
    left: u16,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PanelScreen {
    pub orientation: Orientation,
    width: u16,
    height: u16,
    density: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    work_area: Option<WorkArea>,
    safe_insets: Insets,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct WorkArea {
    width: u16,
    height: u16,
}

impl PanelScreen {
    pub fn valid(&self) -> bool {
        const MAX_DIMENSION: u16 = 16_384;
        (1..=MAX_DIMENSION).contains(&self.width)
            && (1..=MAX_DIMENSION).contains(&self.height)
            && (0.25..=10.0).contains(&self.density)
            && self.work_area.as_ref().is_none_or(|area| {
                (1..=self.width).contains(&area.width) && (1..=self.height).contains(&area.height)
            })
            && [
                self.safe_insets.top,
                self.safe_insets.right,
                self.safe_insets.bottom,
                self.safe_insets.left,
            ]
            .into_iter()
            .all(|inset| inset <= MAX_DIMENSION)
    }
}
