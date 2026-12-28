use super::{present, Page};
use serde::{Deserialize, Serialize};

pub(super) const NAVIGATION_METRIC: &str = "navigation.button";

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct NavigationButton {
    action: NavigationAction,
    icon: NavigationIcon,
    size: NavigationSize,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    target_page_id: Option<String>,
}

impl NavigationButton {
    pub(super) fn valid(&self, pages: &[Page]) -> bool {
        match (&self.action, &self.target_page_id) {
            (NavigationAction::Page, Some(target)) => pages.iter().any(|page| page.id == *target),
            (NavigationAction::Page, None) | (_, Some(_)) => false,
            (_, None) => true,
        }
    }
}

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
enum NavigationAction {
    Page,
    Next,
    Previous,
    TogglePin,
}

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
enum NavigationIcon {
    None,
    ArrowRight,
    ArrowLeft,
    Pin,
}

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
enum NavigationSize {
    Small,
    Medium,
    Large,
}
