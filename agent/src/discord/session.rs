use super::{
    oauth,
    rpc::{Rejected, Rpc},
    save, Action, Change, Command, Credentials, Status, Voice, Worker, OFFLINE, STALE,
};
use axum::Json;
use serde_json::{json, Value};
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::{
    io::{AsyncRead, AsyncWrite},
    sync::mpsc,
    time::Duration,
};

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

    async fn authenticate(&self, rpc: &mut Rpc, config: &mut Credentials) -> Result<(), Status> {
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
        self.authenticate(&mut rpc, config).await?;
        let mut current = subscribe(&mut rpc).await?;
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
                    match event["evt"].as_str() {
                        // Events may be partial, or queued behind a newer command
                        // response. Read the current pair of flags in either case.
                        Some("VOICE_SETTINGS_UPDATE") => current.read_settings(&mut rpc).await?,
                        Some("VOICE_CHANNEL_SELECT") => current.channel = channel(&mut rpc).await?,
                        _ => continue,
                    }
                }
                Some(command) = commands.recv() => {
                    self.execute(&mut rpc, command, &mut current).await?;
                    continue;
                }
                _ = check.tick() => {
                    if config.token.as_ref().is_some_and(|t| t.expires_at <= now() + 60) {
                        self.authenticate(&mut rpc, config).await?;
                    }
                    current = read_voice(&mut rpc).await?;
                }
            }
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
            change,
            sent,
            reply,
        } = command;
        if reply.is_closed()
            || sent.elapsed() >= Duration::from_secs(1)
            || change.revision != self.data().await?.discord.snapshot.revision
            || !crate::desktop::unlocked()
        {
            let _ = reply.send(Err(STALE));
            return Ok(());
        }
        match current.apply(rpc, change).await {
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
) -> Result<(), Status> {
    rpc.call(
        "AUTHENTICATE",
        json!({"access_token":token.access_token}),
        None,
    )
    .await?;
    Ok(())
}

impl Change {
    pub(super) fn args(&self) -> Value {
        match self.action {
            Action::Mute => json!({"mute":self.value}),
            Action::Deaf => json!({"deaf":self.value}),
        }
    }
}

impl Voice {
    pub(super) async fn apply<S: AsyncRead + AsyncWrite + Unpin>(
        &mut self,
        rpc: &mut Rpc<S>,
        change: Change,
    ) -> Result<(), Status> {
        let settings = rpc.call("SET_VOICE_SETTINGS", change.args(), None).await?;
        if self.settings(&settings).is_err() {
            self.read_settings(rpc).await?;
        }
        Ok(())
    }

    async fn read_settings<S: AsyncRead + AsyncWrite + Unpin>(
        &mut self,
        rpc: &mut Rpc<S>,
    ) -> Result<(), Status> {
        self.settings(&rpc.call("GET_VOICE_SETTINGS", json!({}), None).await?)
    }

    fn settings(&mut self, data: &Value) -> Result<(), Status> {
        let mute = data["mute"].as_bool().ok_or(Status::Unavailable)?;
        let deaf = data["deaf"].as_bool().ok_or(Status::Unavailable)?;
        self.mute = Some(mute);
        self.deaf = Some(deaf);
        Ok(())
    }
}

async fn channel<S: AsyncRead + AsyncWrite + Unpin>(
    rpc: &mut Rpc<S>,
) -> Result<Option<String>, Status> {
    let channel = rpc
        .call("GET_SELECTED_VOICE_CHANNEL", json!({}), None)
        .await?;
    if channel.is_null() {
        return Ok(None);
    }
    Ok(Some(
        channel["name"]
            .as_str()
            .filter(|v| !v.is_empty())
            .unwrap_or("Звонок")
            .to_owned(),
    ))
}

async fn read_voice<S: AsyncRead + AsyncWrite + Unpin>(rpc: &mut Rpc<S>) -> Result<Voice, Status> {
    let mut voice = Voice::default();
    voice.read_settings(rpc).await?;
    voice.channel = channel(rpc).await?;
    Ok(voice)
}

pub(super) async fn subscribe<S: AsyncRead + AsyncWrite + Unpin>(
    rpc: &mut Rpc<S>,
) -> Result<Voice, Status> {
    for topic in ["VOICE_SETTINGS_UPDATE", "VOICE_CHANNEL_SELECT"] {
        rpc.call("SUBSCRIBE", json!({}), Some(topic)).await?;
    }
    read_voice(rpc).await
}
