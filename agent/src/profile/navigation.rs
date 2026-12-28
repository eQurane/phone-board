use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum Indicator {
    #[default]
    Dots,
    Numbers,
    Names,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum Position {
    Top,
    #[default]
    Bottom,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum Visibility {
    #[default]
    Always,
    AutoHide,
    Hidden,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum Placement {
    #[default]
    Separate,
    Overlay,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct DashboardNavigation {
    indicator: Indicator,
    position: Position,
    visibility: Visibility,
    placement: Placement,
    show_arrows: bool,
    show_countdown: bool,
}

impl DashboardNavigation {
    pub(super) fn is_default(&self) -> bool {
        self == &Self::default()
    }
}
