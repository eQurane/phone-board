use serde::{Deserialize, Serialize};

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PageCanvas {
    width: u16,
    height: u16,
    mode: ScaleMode,
    align_x: Alignment,
    align_y: Alignment,
    letterbox_color: String,
}

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "lowercase")]
enum ScaleMode {
    Fit,
    Stretch,
}

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "lowercase")]
enum Alignment {
    Start,
    Center,
    End,
}

impl PageCanvas {
    pub(super) fn valid(&self) -> bool {
        const MAX_DIMENSION: u16 = 16_384;
        (1..=MAX_DIMENSION).contains(&self.width)
            && (1..=MAX_DIMENSION).contains(&self.height)
            && self.letterbox_color.strip_prefix('#').is_some_and(|color| {
                color.len() == 6 && color.bytes().all(|byte| byte.is_ascii_hexdigit())
            })
    }
}

#[cfg(test)]
mod tests {
    use crate::profile::Layout;
    use serde_json::{json, to_value};

    #[test]
    fn canvas_round_trips_through_published_layout() {
        let mut wire = to_value(Layout::default()).unwrap();
        let canvas = json!({
            "width": 730, "height": 290, "mode": "stretch",
            "alignX": "end", "alignY": "start", "letterboxColor": "#1144bb"
        });
        wire["dashboards"]["landscape"]["pages"][0]["canvas"] = canvas.clone();
        let layout: Layout = serde_json::from_value(wire.clone()).unwrap();
        assert!(layout.valid());
        assert_eq!(to_value(layout).unwrap(), wire);

        wire["dashboards"]["landscape"]["pages"][0]["canvas"]["width"] = json!(0);
        assert!(!serde_json::from_value::<Layout>(wire.clone())
            .unwrap()
            .valid());

        wire["dashboards"]["landscape"]["pages"][0]["canvas"] = json!(null);
        assert!(serde_json::from_value::<Layout>(wire).is_err());
    }
}
