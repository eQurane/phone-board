use super::{discord_panel::PanelCommand, Voice};
use serde::Serialize;
use serde_json::Value;
use tokio::time::Instant;

const MAX_MEMBERS: usize = 64;
const MAX_PINGS: usize = 20;

#[derive(Clone, Default)]
pub(super) struct Identity {
    pub(super) id: Option<String>,
    pub(super) avatar: Option<String>,
    pub(super) username: Option<String>,
}

impl Identity {
    pub(super) fn from_user(user: &Value) -> Self {
        Self {
            id: snowflake(&user["id"]).map(str::to_owned),
            avatar: super::avatars::hash(user),
            username: label(&user["username"]).or_else(|| label(&user["global_name"])),
        }
    }
}

#[derive(Clone, Default)]
pub(super) struct Call {
    pub(super) identity: Identity,
    pub(super) channel_id: Option<String>,
    pub(super) guild_id: Option<String>,
    pub(super) guild: Option<String>,
    pub(super) joined: Option<Instant>,
    pub(super) members: Vec<Member>,
    pub(super) latency: Latency,
}

#[derive(Clone, Serialize)]
pub(super) struct Member {
    #[serde(skip)]
    pub(super) avatar: Option<String>,
    #[serde(flatten)]
    state: MemberState,
    speaking: bool,
}

#[derive(Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct MemberState {
    id: String,
    name: String,
    #[serde(rename = "self")]
    is_self: bool,
    bot: bool,
    mute: bool,
    deaf: bool,
    local_mute: bool,
    volume: u16,
}

impl Member {
    pub(super) fn id(&self) -> &str {
        &self.state.id
    }

    fn new(id: &str, identity: &Identity) -> Self {
        Self {
            avatar: None,
            state: MemberState {
                id: id.into(),
                name: "Участник".into(),
                is_self: identity.id.as_deref() == Some(id),
                bot: false,
                mute: false,
                deaf: false,
                local_mute: false,
                volume: 100,
            },
            speaking: false,
        }
    }

    fn update(&mut self, data: &Value) {
        let user = &data["user"];
        if user.get("avatar").is_some() {
            self.avatar = super::avatars::hash(user);
        }
        if let Some(name) = label(&data["nick"])
            .or_else(|| label(&user["global_name"]))
            .or_else(|| label(&user["username"]))
        {
            self.state.name = name;
        }
        if let Some(bot) = user["bot"].as_bool() {
            self.state.bot = bot;
        }
        let voice = &data["voice_state"];
        if let Some(mute) = either_flag(&voice["mute"], &voice["self_mute"]) {
            self.state.mute = mute;
        }
        if let Some(deaf) = either_flag(&voice["deaf"], &voice["self_deaf"]) {
            self.state.deaf = deaf;
        }
        self.settings(data);
    }

    pub(super) fn settings(&mut self, data: &Value) {
        if let Some(mute) = data["mute"].as_bool() {
            self.state.local_mute = mute;
        }
        if let Some(volume) = volume(&data["volume"]) {
            self.state.volume = volume;
        }
    }
}

#[derive(Clone, Default)]
pub(super) struct Latency {
    pub(super) ping: Option<f64>,
    pub(super) average: Option<f64>,
    pub(super) pings: Vec<f64>,
}

impl Latency {
    fn from_connection(data: &Value) -> Self {
        if data["state"] != "VOICE_CONNECTED" {
            return Self::default();
        }
        let pings: Vec<_> = data["pings"]
            .as_array()
            .into_iter()
            .flatten()
            .take(MAX_PINGS)
            .filter_map(ping)
            .collect();
        Self {
            ping: ping(&data["last_ping"]).or_else(|| pings.first().copied()),
            average: ping(&data["average_ping"]),
            pings,
        }
    }
}

fn snowflake(value: &Value) -> Option<&str> {
    let id = value.as_str()?;
    (id.len() <= 20
        && !id.starts_with('0')
        && id.bytes().all(|byte| byte.is_ascii_digit())
        && id.parse::<u64>().is_ok())
    .then_some(id)
}

fn member_id(data: &Value) -> Option<&str> {
    snowflake(&data["user"]["id"]).or_else(|| snowflake(&data["user_id"]))
}

fn either_flag(a: &Value, b: &Value) -> Option<bool> {
    match (a.as_bool(), b.as_bool()) {
        (None, None) => None,
        (a, b) => Some(a.unwrap_or_default() || b.unwrap_or_default()),
    }
}

pub(super) fn label(value: &Value) -> Option<String> {
    value
        .as_str()
        .filter(|text| !text.is_empty())
        .map(|text| text.chars().take(128).collect())
}

pub(super) fn volume(value: &Value) -> Option<u16> {
    value
        .as_f64()
        .map(|number| number.round().clamp(0.0, 200.0) as u16)
}

fn ping(value: &Value) -> Option<f64> {
    value.as_f64().filter(|number| *number >= 0.0)
}

impl Call {
    fn sort_members(&mut self) {
        self.members.sort_unstable_by(|a, b| {
            (!a.state.is_self, a.state.id.as_str()).cmp(&(!b.state.is_self, b.state.id.as_str()))
        });
    }

    pub(super) fn member_mut(&mut self, id: &str) -> Option<&mut Member> {
        self.members.iter_mut().find(|member| member.state.id == id)
    }

    fn update_member(&mut self, data: &Value, previous: &[Member]) {
        let Some(id) = member_id(data) else { return };
        if let Some(member) = self.member_mut(id) {
            member.update(data);
            return;
        }
        let mut member = previous
            .iter()
            .find(|member| member.state.id == id)
            .cloned()
            .unwrap_or_else(|| Member::new(id, &self.identity));
        if self.members.len() == MAX_MEMBERS {
            if !member.state.is_self {
                return;
            }
            self.members.pop();
        }
        member.update(data);
        self.members.push(member);
        self.sort_members();
    }

    pub(super) fn dispatch(&mut self, topic: &str, data: &Value) -> bool {
        let Some(channel) = self.channel_id.as_deref() else {
            return false;
        };
        if snowflake(&data["channel_id"]).is_some_and(|id| id != channel) {
            return false;
        }
        match topic {
            "VOICE_STATE_CREATE" | "VOICE_STATE_UPDATE" => self.update_member(data, &[]),
            "VOICE_STATE_DELETE" => {
                if let Some(id) = member_id(data) {
                    self.members.retain(|member| member.state.id != id);
                }
            }
            "SPEAKING_START" | "SPEAKING_STOP" => {
                if let Some(member) = member_id(data).and_then(|id| self.member_mut(id)) {
                    member.speaking = topic == "SPEAKING_START";
                }
            }
            "VOICE_CONNECTION_STATUS" => self.latency = Latency::from_connection(data),
            _ => return false,
        }
        true
    }
}

pub(super) enum PanelAction<'a> {
    Mute(bool),
    Deaf(bool),
    Volume(u16),
    Disconnect,
    MemberMute(&'a str, bool),
    MemberVolume(&'a str, u16),
}

impl Voice {
    pub(super) fn controls_changed(&self, next: &Self) -> bool {
        self.channel != next.channel
            || self.mute != next.mute
            || self.deaf != next.deaf
            || self.volume != next.volume
            || self.call.channel_id != next.call.channel_id
            || self.call.joined != next.call.joined
            || !self.call.members.iter().map(|member| &member.state).eq(next
                .call
                .members
                .iter()
                .map(|member| &member.state))
    }

    pub(super) fn update_channel(&mut self, channel: &Value, rejoined: bool) {
        let channel_id = snowflake(&channel["id"]).map(str::to_owned);
        let guild_id = snowflake(&channel["guild_id"]).map(str::to_owned);
        let joined = !channel.is_null();
        if rejoined || self.call.channel_id != channel_id || self.channel.is_some() != joined {
            self.call.joined = joined.then(Instant::now);
            self.call.members.clear();
            self.call.latency = Latency::default();
        }
        if self.call.guild_id != guild_id {
            self.call.guild = None;
        }
        self.call.channel_id = channel_id;
        self.call.guild_id = guild_id;
        self.channel = joined.then(|| label(&channel["name"]).unwrap_or_else(|| "Звонок".into()));

        if let Some(states) = channel["voice_states"].as_array() {
            let previous = std::mem::take(&mut self.call.members);
            for state in states {
                self.call.update_member(state, &previous);
            }
        }
    }

    pub(super) fn panel_action<'a>(&self, command: &'a PanelCommand) -> Option<PanelAction<'a>> {
        let target = command.target.as_str();
        let member = || {
            self.call.identity.id.is_some()
                && self.call.channel_id.is_some()
                && self
                    .call
                    .members
                    .iter()
                    .any(|member| member.state.id == target && !member.state.is_self)
        };
        let value = command.value;
        if command.button.is_some() {
            match command.action.as_str() {
                "mute" if self.mute != Some(value == 0) => return None,
                "deaf" if self.deaf != Some(value == 0) => return None,
                _ => {}
            }
        }
        match (command.action.as_str(), target, value) {
            ("mute", "", 0 | 1) => Some(PanelAction::Mute(value == 1)),
            ("deaf", "", 0 | 1) => Some(PanelAction::Deaf(value == 1)),
            ("volume", "", 0..=200) => Some(PanelAction::Volume(value)),
            ("disconnect", "", 0) if self.channel.is_some() => Some(PanelAction::Disconnect),
            ("memberMute", _, 0 | 1) if member() => {
                Some(PanelAction::MemberMute(target, value == 1))
            }
            ("memberVolume", _, 0..=200) if member() => {
                Some(PanelAction::MemberVolume(target, value))
            }
            _ => None,
        }
    }
}
