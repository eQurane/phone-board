use super::{
    oauth,
    rpc::{Rejected, Rpc},
    save,
    state::{label, volume, Identity, PanelAction},
    Action, Change, Command, Credentials, Request, Status, Voice, Worker, OFFLINE, QUEUE_TIMEOUT,
    REPLY_TIMEOUT, STALE,
};
use axum::Json;
use serde_json::{json, Value};
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::{
    io::{AsyncRead, AsyncWrite},
    sync::mpsc,
    time::{timeout_at, Duration},
};

const CHANNEL_TOPICS: [&str; 5] = [
    "VOICE_STATE_CREATE",
    "VOICE_STATE_UPDATE",
    "VOICE_STATE_DELETE",
    "SPEAKING_START",
    "SPEAKING_STOP",
];

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

impl From<anyhow::Error> for Status {
    fn from(error: anyhow::Error) -> Self {
        if error.is::<Rejected>() {
            Self::Denied
        } else {
            Self::Unavailable
        }
    }
}

impl From<oauth::Error> for Status {
    fn from(error: oauth::Error) -> Self {
        match error {
            oauth::Error::Denied => Self::Denied,
            oauth::Error::Unavailable => Self::Unavailable,
        }
    }
}

impl Worker<'_> {
    async fn persist(&self, config: &mut Credentials, token: oauth::Token) -> Result<(), Status> {
        config.token = Some(token);
        let data = self.data().await?;
        save(&data.db, config).map_err(|_| Status::Error)
    }

    async fn authorize(&self, rpc: &mut Rpc, config: &mut Credentials) -> Result<(), Status> {
        self.data().await?.discord.set_status(Status::Authorizing);
        let grant = rpc
            .call(
                "AUTHORIZE",
                json!({
                    "client_id": config.client_id, "scopes": ["rpc", "rpc.voice.read", "rpc.voice.write"]
                }),
                None,
            )
            .await
            .map_err(|_| Status::Denied)?;
        let code = grant["code"].as_str().ok_or(Status::Denied)?;
        let token = oauth::exchange(&config.client_id, &config.client_secret, code)
            .await
            .map_err(|error| match error {
                oauth::Error::Denied => Status::Denied,
                // A code can only be used once. Don't reopen a consent dialog on a timer.
                oauth::Error::Unavailable => Status::Error,
            })?;
        self.persist(config, token).await
    }

    async fn authenticate(
        &self,
        rpc: &mut Rpc,
        config: &mut Credentials,
    ) -> Result<Identity, Status> {
        let token = config.token.as_ref().ok_or(Status::Denied)?;
        if token.expires_at <= now() + 60 {
            let renewed = oauth::refresh(&config.client_id, &config.client_secret, token).await?;
            self.persist(config, renewed).await?;
        }
        let token = config.token.as_ref().ok_or(Status::Denied)?;
        authenticate_token(rpc, token).await
    }

    pub(super) async fn session(&self, config: &mut Credentials) -> Result<(), Status> {
        let mut rpc = Rpc::connect(&config.client_id).await.map_err(|error| {
            if error.is::<Rejected>() {
                Status::Denied
            } else {
                Status::Waiting
            }
        })?;
        if config.token.is_none() {
            self.authorize(&mut rpc, config).await?;
        }
        let identity = self.authenticate(&mut rpc, config).await?;
        let mut current = subscribe(&mut rpc, identity).await?;
        let mut subscriptions = ChannelSubscriptions::default();
        subscriptions.update(&mut rpc, &mut current).await?;
        let (sender, mut commands) = mpsc::channel(1);
        {
            let mut data = self.data().await?;
            data.discord.commands = Some(sender);
            data.discord.publish(current.clone());
        }

        // Maintain the IPC session independently of editor and USB visibility.
        // Reconcile occasionally in case Discord missed an event or the PC slept.
        let mut check = tokio::time::interval(Duration::from_secs(30));
        check.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        check.tick().await;
        loop {
            tokio::select! {
                biased;
                event = rpc.event() => {
                    let event = event?;
                    let payload = &event["data"];
                    match event["evt"].as_str().unwrap_or_default() {
                        // Events may be partial, or queued behind a newer command
                        // response. Read the current pair of flags in either case.
                        "VOICE_SETTINGS_UPDATE" => current.read_settings(&mut rpc).await?,
                        "VOICE_CHANNEL_SELECT" => {
                            let rejoined = payload.get("channel_id").is_some()
                                && payload["channel_id"].as_str() != current.call.channel_id.as_deref();
                            current.read_channel(&mut rpc, rejoined).await?;
                        }
                        topic if current.call.dispatch(topic, payload) => {}
                        _ => continue,
                    }
                }
                Some(command) = commands.recv() => {
                    self.execute(&mut rpc, command, &mut current).await?;
                }
                _ = check.tick() => {
                    if config.token.as_ref().is_some_and(|t| t.expires_at <= now() + 60) {
                        self.authenticate(&mut rpc, config).await?;
                    }
                    current.read_settings(&mut rpc).await?;
                    current.read_channel(&mut rpc, false).await?;
                }
            }
            subscriptions.update(&mut rpc, &mut current).await?;
            self.data().await?.discord.publish(current.clone());
        }
    }

    async fn execute(
        &self,
        rpc: &mut Rpc,
        command: Command,
        current: &mut Voice,
    ) -> Result<(), Status> {
        let Command {
            request,
            sent,
            reply,
        } = command;
        let action = {
            let data = self.data().await?;
            if reply.is_closed()
                || sent.elapsed() >= QUEUE_TIMEOUT
                || request.revision() != data.discord.snapshot.revision
                || !crate::desktop::unlocked()
            {
                None
            } else {
                match &request {
                    Request::Editor(change) => Some(change.action()),
                    Request::Panel(command)
                        if crate::discord_panel::allowed(self.app, &data, command) =>
                    {
                        current.panel_action(command)
                    }
                    Request::Panel(_) => None,
                }
            }
        };
        let Some(action) = action else {
            let _ = reply.send(Err(STALE));
            return Ok(());
        };
        let result = timeout_at(sent + REPLY_TIMEOUT, current.apply(rpc, action))
            .await
            .unwrap_or(Err(Status::Unavailable));
        match result {
            Ok(()) => {
                let mut data = self.data().await?;
                data.discord.publish(current.clone());
                let _ = reply.send(Ok(Json(data.discord.snapshot.clone())));
            }
            Err(Status::Denied) => {
                // A rejected write should not interrupt reads or other controllers.
                let _ = reply.send(Err((
                    axum::http::StatusCode::BAD_GATEWAY,
                    "Discord отклонил команду",
                )));
            }
            Err(_) => {
                let _ = reply.send(Err(OFFLINE));
                return Err(Status::Unavailable);
            }
        }
        Ok(())
    }
}

pub(super) async fn authenticate_token<S: AsyncRead + AsyncWrite + Unpin>(
    rpc: &mut Rpc<S>,
    token: &oauth::Token,
) -> Result<Identity, Status> {
    let data = rpc
        .call(
            "AUTHENTICATE",
            json!({"access_token":token.access_token}),
            None,
        )
        .await?;
    Ok(Identity::from_user(&data["user"]))
}

impl Change {
    pub(super) fn action(&self) -> PanelAction<'static> {
        match self.action {
            Action::Mute => PanelAction::Mute(self.value),
            Action::Deaf => PanelAction::Deaf(self.value),
        }
    }
}

impl PanelAction<'_> {
    pub(super) fn rpc(&self) -> (&'static str, Value) {
        match self {
            Self::Mute(value) => ("SET_VOICE_SETTINGS", json!({"mute": value})),
            Self::Deaf(value) => ("SET_VOICE_SETTINGS", json!({"deaf": value})),
            Self::Volume(value) => ("SET_VOICE_SETTINGS", json!({"output": {"volume": value}})),
            Self::Disconnect => ("SELECT_VOICE_CHANNEL", json!({"channel_id": null})),
            Self::MemberMute(id, value) => (
                "SET_USER_VOICE_SETTINGS",
                json!({"user_id": id, "mute": value}),
            ),
            Self::MemberVolume(id, value) => (
                "SET_USER_VOICE_SETTINGS",
                json!({"user_id": id, "volume": value}),
            ),
        }
    }
}

impl Voice {
    pub(super) async fn apply<S: AsyncRead + AsyncWrite + Unpin>(
        &mut self,
        rpc: &mut Rpc<S>,
        action: PanelAction<'_>,
    ) -> Result<(), Status> {
        let (cmd, args) = action.rpc();
        let result = rpc.call(cmd, args, None).await?;
        match action {
            PanelAction::Mute(_) | PanelAction::Deaf(_) | PanelAction::Volume(_) => {
                self.volume = volume(&result["output"]["volume"]).or(self.volume);
                if self.settings(&result).is_err()
                    || (matches!(action, PanelAction::Volume(_))
                        && volume(&result["output"]["volume"]).is_none())
                {
                    self.read_settings(rpc).await?;
                }
            }
            PanelAction::Disconnect => {
                if result.is_null() {
                    self.update_channel(&result, false);
                } else {
                    self.read_channel(rpc, false).await?;
                }
                if self.channel.is_some() {
                    return Err(Status::Denied);
                }
            }
            PanelAction::MemberMute(id, _) | PanelAction::MemberVolume(id, _) => {
                let has_value = match action {
                    PanelAction::MemberMute(..) => result["mute"].is_boolean(),
                    _ => volume(&result["volume"]).is_some(),
                };
                if !has_value {
                    self.read_channel(rpc, false).await?;
                } else if let Some(member) = self.call.member_mut(id) {
                    member.settings(&result);
                }
            }
        }
        Ok(())
    }

    async fn read_settings<S: AsyncRead + AsyncWrite + Unpin>(
        &mut self,
        rpc: &mut Rpc<S>,
    ) -> Result<(), Status> {
        let data = rpc.call("GET_VOICE_SETTINGS", json!({}), None).await?;
        self.settings(&data)?;
        self.volume = volume(&data["output"]["volume"]);
        Ok(())
    }

    fn settings(&mut self, data: &Value) -> Result<(), Status> {
        let mute = data["mute"].as_bool().ok_or(Status::Unavailable)?;
        let deaf = data["deaf"].as_bool().ok_or(Status::Unavailable)?;
        self.mute = Some(mute);
        self.deaf = Some(deaf);
        Ok(())
    }

    async fn read_channel<S: AsyncRead + AsyncWrite + Unpin>(
        &mut self,
        rpc: &mut Rpc<S>,
        rejoined: bool,
    ) -> Result<(), Status> {
        let channel = rpc
            .call("GET_SELECTED_VOICE_CHANNEL", json!({}), None)
            .await?;
        self.update_channel(&channel, rejoined);
        Ok(())
    }
}

pub(super) async fn subscribe<S: AsyncRead + AsyncWrite + Unpin>(
    rpc: &mut Rpc<S>,
    identity: Identity,
) -> Result<Voice, Status> {
    for topic in ["VOICE_SETTINGS_UPDATE", "VOICE_CHANNEL_SELECT"] {
        rpc.call("SUBSCRIBE", json!({}), Some(topic)).await?;
    }
    let mut voice = Voice::default();
    voice.call.identity = identity;
    voice.read_settings(rpc).await?;
    voice.read_channel(rpc, false).await?;
    rpc.optional("SUBSCRIBE", json!({}), Some("VOICE_CONNECTION_STATUS"))
        .await?;
    Ok(voice)
}

#[derive(Default)]
pub(super) struct ChannelSubscriptions {
    channel: Option<String>,
    topics: Vec<&'static str>,
}

impl ChannelSubscriptions {
    pub(super) async fn update<S: AsyncRead + AsyncWrite + Unpin>(
        &mut self,
        rpc: &mut Rpc<S>,
        voice: &mut Voice,
    ) -> Result<(), Status> {
        if self.channel == voice.call.channel_id {
            return Ok(());
        }
        if let Some(old) = &self.channel {
            for topic in self.topics.drain(..) {
                rpc.optional("UNSUBSCRIBE", json!({"channel_id": old}), Some(topic))
                    .await?;
            }
            // Scoped payloads may only identify the user. Clear frames read from the
            // old subscriptions before starting to listen on the new channel.
            rpc.discard_events(&CHANNEL_TOPICS);
        }
        self.channel = voice.call.channel_id.clone();
        if let Some(id) = &self.channel {
            for topic in CHANNEL_TOPICS {
                if rpc
                    .optional("SUBSCRIBE", json!({"channel_id": id}), Some(topic))
                    .await?
                    .is_some()
                {
                    self.topics.push(topic);
                }
            }
        }
        if voice.call.guild.is_none() {
            if let Some(id) = &voice.call.guild_id {
                voice.call.guild = rpc
                    .optional("GET_GUILD", json!({"guild_id": id}), None)
                    .await?
                    .and_then(|guild| label(&guild["name"]));
            }
        }
        Ok(())
    }
}
