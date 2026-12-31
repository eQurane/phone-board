//! Only a published, visible card can request its own actions.
use crate::{profile::Card, App, Data};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Part {
    Channel,
    Controls,
    Members,
    Volume,
    Profile,
    Connection,
}

use Part::*;

pub fn valid_parts(card: &Card) -> bool {
    card.parts.as_ref().is_none_or(|parts| {
        card.metric == "discord.voice"
            && (1..=6).contains(&parts.len())
            && parts
                .iter()
                .enumerate()
                .all(|(i, part)| !parts[..i].contains(part))
    })
}

pub(crate) fn contains(card: &Card, part: Part) -> bool {
    card.metric == "discord.voice"
        && card
            .parts
            .as_deref()
            .unwrap_or(&[Channel, Controls, Members])
            .contains(&part)
}

pub struct PanelCommand {
    pub button: Option<String>,
    pub session: u64,
    pub version: u64,
    pub card: String,
    pub revision: u64,
    pub action: String,
    pub target: String,
    pub value: u16,
}

fn permits(card: &Card, cmd: &PanelCommand) -> bool {
    if let Some(id) = &cmd.button {
        return cmd.target.is_empty()
            && cmd.value <= u16::from(cmd.action != "disconnect")
            && card
                .widget
                .as_ref()
                .and_then(|widget| widget.button(id))
                .and_then(|button| button.discord())
                == Some(cmd.action.as_str());
    }
    let member =
        (1..=20).contains(&cmd.target.len()) && cmd.target.bytes().all(|c| c.is_ascii_digit());
    match cmd.action.as_str() {
        "memberVolume" => member && contains(card, Members) && cmd.value <= 200,
        "memberMute" => member && contains(card, Members) && cmd.value <= 1,
        _ if !cmd.target.is_empty() => false,
        "volume" => contains(card, Volume) && cmd.value <= 200,
        "mute" => contains(card, Controls) && cmd.value <= 1,
        "deaf" => contains(card, Controls) && cmd.value <= 1,
        "disconnect" => contains(card, Controls) && cmd.value == 0,
        _ => false,
    }
}

pub fn allowed(app: &App, data: &Data, cmd: &PanelCommand) -> bool {
    data.controls_allowed()
        && data.paired.is_some()
        && cmd.session == *app.session.borrow()
        && cmd.version == data.panel_layout().version
        && data
            .viewport
            .as_ref()
            .is_some_and(|v| v.cards.contains(&cmd.card))
        && data
            .panel_layout()
            .all_cards()
            .any(|c| c.id == cmd.card && permits(c, cmd))
}

fn uses_discord(card: &Card) -> bool {
    card.is_discord()
        || card.widget.as_ref().is_some_and(|widget| {
            widget
                .visible_layers()
                .any(|layer| layer.discord().is_some())
        })
}

// Only send the data required by the visible sections.
fn project(mut state: Value, cards: &[&Card]) -> Value {
    let has = |part| cards.iter().any(|c| contains(c, part));
    let controls = has(Controls);
    let buttons: Vec<_> = cards
        .iter()
        .filter_map(|c| c.widget.as_ref())
        .flat_map(|widget| widget.visible_layers())
        .filter_map(|layer| layer.discord())
        .collect();
    if !has(Members) {
        if let Some(users) = state["members"].as_array_mut() {
            users.retain(|user| has(Profile) && user["self"] == true);
        }
    }
    if !has(Channel) && !has(Members) {
        state["memberCount"] = json!(state["members"].as_array().map_or(0, Vec::len));
    }
    if !has(Profile) {
        state["username"] = Value::Null;
        state["avatar"] = Value::Null;
    }
    if !has(Channel) && !has(Profile) {
        state["guild"] = Value::Null;
        state["elapsed"] = Value::Null;
    }
    if !has(Channel) && !has(Members) && !has(Profile) && !has(Connection) && !controls {
        state["channel"] = if buttons.contains(&"disconnect") && !state["channel"].is_null() {
            json!("Голосовой канал")
        } else {
            Value::Null
        };
    }
    if !has(Connection) {
        state["ping"] = Value::Null;
        state["averagePing"] = Value::Null;
        state["pings"] = json!([]);
    }
    if !has(Volume) {
        state["volume"] = Value::Null;
    }
    if !has(Profile) && !controls {
        for key in ["mute", "deaf"] {
            if !buttons.contains(&key) {
                state[key] = Value::Null;
            }
        }
    }
    state
}

pub fn visible(data: &Data) -> bool {
    data.viewport.as_ref().is_some_and(|v| {
        v.visible
            && data
                .panel_layout()
                .all_cards()
                .any(|c| v.cards.contains(&c.id) && uses_discord(c))
    })
}

pub fn frame(data: &Data, version: Option<u64>) -> Option<String> {
    let viewport = data.viewport.as_ref()?;
    if !viewport.visible || version != Some(data.panel_layout().version) {
        return None;
    }
    let cards: Vec<_> = data
        .panel_layout()
        .all_cards()
        .filter(|c| viewport.cards.contains(&c.id) && uses_discord(c))
        .collect();
    if cards.is_empty() {
        return None;
    }
    let state = project(data.discord.panel(), &cards);
    Some(
        json!({"type":"discord","version":data.panel_layout().version,"discord":state}).to_string(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profile::Layout;

    #[test]
    fn microphone_widget_cannot_leave_a_call_or_use_a_hidden_button() {
        let mut layout = Layout::default();
        let mut card = serde_json::to_value(&layout.dashboards.portrait.pages[0].cards[0]).unwrap();
        card["metric"] = json!("widget");
        card["bar"] = json!(false);
        let layer = |id: &str, action: &str, hidden: bool| {
            json!({"id":id,"kind":"button","action":action,
            "hidden":hidden,"x":0,"y":0,"w":80,"h":32,"color":"#abcdef","open":[]})
        };
        card["widget"] = json!({"id":"call","name":"Voice","width":160,"height":80,
            "layers":[layer("mic","discordMute",false),layer("leave","disconnect",true)]});
        layout.dashboards.portrait.pages[0].cards[0] = serde_json::from_value(card).unwrap();
        assert!(layout.valid());
        let card = &layout.dashboards.portrait.pages[0].cards[0];
        let mut cmd = PanelCommand {
            session: 1,
            version: 1,
            card: card.id.clone(),
            button: Some("mic".into()),
            revision: 7,
            action: "mute".into(),
            value: 1,
            target: String::new(),
        };
        assert!(permits(card, &cmd));
        cmd.action = "disconnect".into();
        cmd.value = 0;
        assert!(!permits(card, &cmd));
        cmd.button = Some("leave".into());
        assert!(!permits(card, &cmd));
        let frame = project(
            json!({"mute":false,"deaf":true,"members":[],"channel":"private"}),
            &[card],
        );
        assert_eq!(frame["mute"], false);
        assert!(frame["deaf"].is_null() && frame["channel"].is_null());
    }

    #[test]
    fn published_sections_limit_actions_and_data() {
        let mut layout = Layout::default();
        layout.dashboards.portrait.pages[0].cards[0].metric = "discord.voice".into();
        assert!(layout.valid());
        assert!(!layout.selected().contains("discord.voice"));
        let card = &mut layout.dashboards.portrait.pages[0].cards[0];
        let mut cmd = PanelCommand {
            button: None,
            session: 1,
            version: 1,
            card: card.id.clone(),
            revision: 0,
            action: "mute".into(),
            value: 1,
            target: String::new(),
        };
        assert!(permits(card, &cmd));
        card.parts = Some(vec![Channel]);
        assert!(!permits(card, &cmd));
        card.parts = Some(vec![Members]);
        cmd.action = "memberVolume".into();
        cmd.value = 200;
        assert!(!permits(card, &cmd));
        cmd.target = "123".into();
        assert!(permits(card, &cmd));
        cmd.value = 201;
        assert!(!permits(card, &cmd));
        card.metric = "discord.mute".into();
        assert!(!valid_parts(card));
        card.metric = "discord.voice".into();
        card.parts = Some(vec![Volume]);
        let filtered = project(
            json!({"mute":true,"members":[{"name":"Private"}],"channel":"secret","username":"owner"}),
            &[card],
        );
        assert!(filtered["mute"].is_null());
        assert_eq!(filtered["members"], json!([]));
        assert!(filtered["channel"].is_null() && filtered["username"].is_null());
        card.parts = Some(vec![Profile, Profile]);
        assert!(!valid_parts(card));
    }
}
