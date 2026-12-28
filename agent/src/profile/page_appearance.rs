use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct DashboardWorkspace {
    show_brand: bool,
    show_status: bool,
    show_page_name: bool,
    avoid_cutout: bool,
    padding: u8,
    gap: u8,
    card_radius: u8,
}

impl DashboardWorkspace {
    pub(super) fn valid(&self) -> bool {
        self.padding <= 64 && self.gap <= 64 && self.card_radius <= 48
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct PageAppearance {
    background: PageBackground,
    card_opacity: u8,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "lowercase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum PageBackground {
    Solid {
        color: String,
    },
    Linear {
        color: String,
        end_color: String,
        angle: u16,
    },
    Radial {
        color: String,
        end_color: String,
    },
}

impl PageAppearance {
    pub(super) fn valid(&self) -> bool {
        self.card_opacity <= 100
            && match &self.background {
                PageBackground::Solid { color } => valid_color(color),
                PageBackground::Linear {
                    color,
                    end_color,
                    angle,
                } => valid_color(color) && valid_color(end_color) && *angle <= 360,
                PageBackground::Radial { color, end_color } => {
                    valid_color(color) && valid_color(end_color)
                }
            }
    }
}

fn valid_color(color: &str) -> bool {
    color
        .strip_prefix('#')
        .is_some_and(|value| value.len() == 6 && value.bytes().all(|byte| byte.is_ascii_hexdigit()))
}

#[cfg(test)]
mod tests {
    use crate::profile::Layout;
    use serde_json::{json, to_value};

    #[test]
    fn retains_workspace_and_page_appearance_in_the_publication() {
        let mut publication = json!({
            "version": 2,
            "dashboards": {
                "portrait": {
                    "workspace": {
                        "showBrand": false, "showStatus": true, "showPageName": true, "avoidCutout": false,
                        "padding": 0, "gap": 64, "cardRadius": 48
                    },
                    "pages": [{
                        "id": "p1", "name": "Overview", "cards": [],
                        "appearance": {
                            "background": {"kind": "linear", "color": "#112233", "endColor": "#aabbcc", "angle": 360},
                            "cardOpacity": 0
                        }
                    }]
                },
                "landscape": {"pages": [{"id": "p2", "name": "Wide", "cards": []}]}
            }
        });
        let layout: Layout = serde_json::from_value(publication.clone()).unwrap();
        assert!(layout.valid());
        assert_eq!(to_value(layout).unwrap(), publication);

        publication["dashboards"]["portrait"]["workspace"]["gap"] = json!(65);
        let layout: Layout = serde_json::from_value(publication.clone()).unwrap();
        assert!(!layout.valid());
        publication["dashboards"]["portrait"]["workspace"]["gap"] = json!(64);
        publication["dashboards"]["portrait"]["pages"][0]["appearance"]["background"]["angle"] =
            json!(361);
        let layout: Layout = serde_json::from_value(publication).unwrap();
        assert!(!layout.valid());
    }
}
