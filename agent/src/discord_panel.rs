//! Only a published, visible card can request its own actions.
use crate::{profile::Card, App, Data};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub const DISCORD_PROTOCOL: u8 = 7;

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
    match card.metric.as_str() {
        "discord.voice" => card
            .parts
            .as_deref()
            .unwrap_or(&[Channel, Controls, Members])
            .contains(&part),
        "discord.channel" => part == Channel,
        "discord.members" => part == Members,
        "discord.controls" => part == Controls,
        "discord.volume" => part == Volume,
        "discord.profile" => part == Profile,
        "discord.connection" => part == Connection,
        _ => false,
    }
}

pub struct PanelCommand {
    pub session: u64,
    pub version: u64,
    pub card: String,
    pub revision: u64,
    pub action: String,
    pub target: String,
    pub value: u16,
}

fn permits(card: &Card, cmd: &PanelCommand) -> bool {
    let member =
        (1..=20).contains(&cmd.target.len()) && cmd.target.bytes().all(|c| c.is_ascii_digit());
    match cmd.action.as_str() {
        "memberVolume" => member && contains(card, Members) && cmd.value <= 200,
        "memberMute" => member && contains(card, Members) && cmd.value <= 1,
        _ if !cmd.target.is_empty() => false,
        "volume" => contains(card, Volume) && cmd.value <= 200,
        "mute" => (contains(card, Controls) || card.metric == "discord.mute") && cmd.value <= 1,
        "deaf" => (contains(card, Controls) || card.metric == "discord.deaf") && cmd.value <= 1,
        "disconnect" => {
            (contains(card, Controls) || card.metric == "discord.disconnect") && cmd.value == 0
        }
        _ => false,
    }
}

pub fn allowed(app: &App, data: &Data, cmd: &PanelCommand) -> bool {
    data.streaming()
        && data.paired.is_some()
        && data.panel_protocol.is_some_and(|v| v >= DISCORD_PROTOCOL)
        && cmd.session == *app.session.borrow()
        && cmd.version == data.layout.version
        && data
            .viewport
            .as_ref()
            .is_some_and(|v| v.cards.contains(&cmd.card))
        && data
            .layout
            .all_cards()
            .any(|c| c.id == cmd.card && permits(c, cmd))
}

// A standalone button must not expose the channel roster to the phone.
fn project(mut state: Value, cards: &[&Card]) -> Value {
    let has = |part| cards.iter().any(|c| contains(c, part));
    let controls = has(Controls);
    let flag = |name| cards.iter().any(|c| c.metric == name);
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
    if !has(Channel)
        && !has(Members)
        && !has(Profile)
        && !has(Connection)
        && !controls
        && !flag("discord.disconnect")
    {
        state["channel"] = Value::Null;
    }
    if !has(Connection) {
        state["ping"] = Value::Null;
        state["averagePing"] = Value::Null;
        state["pings"] = json!([]);
    }
    if !has(Volume) {
        state["volume"] = Value::Null;
    }
    if !has(Profile) && !controls && !flag("discord.mute") {
        state["mute"] = Value::Null;
    }
    if !has(Profile) && !controls && !flag("discord.deaf") {
        state["deaf"] = Value::Null;
    }
    state
}

pub fn visible(data: &Data) -> bool {
    data.viewport.as_ref().is_some_and(|v| {
        v.visible
            && data
                .layout
                .all_cards()
                .any(|c| c.is_discord() && v.cards.contains(&c.id))
    })
}

pub fn frame(data: &Data, version: Option<u64>) -> Option<String> {
    let viewport = data.viewport.as_ref()?;
    if !viewport.visible || version != Some(data.layout.version) {
        return None;
    }
    let cards: Vec<_> = data
        .layout
        .all_cards()
        .filter(|c| c.is_discord() && viewport.cards.contains(&c.id))
        .collect();
    if cards.is_empty() {
        return None;
    }
    let state = project(data.discord.panel(), &cards);
    Some(json!({"type":"discord","version":data.layout.version,"discord":state}).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profile::Layout;

    #[test]
    fn published_sections_limit_actions_and_data() {
        let mut layout = Layout::default();
        layout.dashboards.portrait.pages[0].cards[0].metric = "discord.voice".into();
        assert_eq!(layout.protocol(), DISCORD_PROTOCOL);
        assert!(layout.valid());
        assert!(!layout.selected().contains("discord.voice"));
        let card = &mut layout.dashboards.portrait.pages[0].cards[0];
        let mut cmd = PanelCommand {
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
        card.parts = None;
        let filtered = project(
            json!({"mute":true,"members":[{"name":"Private"}],"channel":"secret","username":"owner"}),
            &[card],
        );
        assert_eq!(filtered["mute"], true);
        assert_eq!(filtered["members"], json!([]));
        assert!(filtered["channel"].is_null() && filtered["username"].is_null());
        card.metric = "discord.voice".into();
        card.parts = Some(vec![Profile, Profile]);
        assert!(!valid_parts(card));
    }
}
