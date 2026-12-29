//! Only the authenticated editor can configure the Discord connection.
//! The public snapshot is independent of the layout and contains no credentials.
mod avatars;
mod oauth;
mod rpc;
mod session;
mod state;

use crate::{discord_panel, profile::dpapi, App, Data};
use axum::{extract::State, http::StatusCode, Json};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use state::Call;
use tokio::sync::{mpsc, oneshot, watch};
use tokio::time::{Duration, Instant};

#[derive(Serialize, Deserialize)]
struct Credentials {
    client_id: String,
    client_secret: String,
    token: Option<oauth::Token>,
}

fn load(db: &Connection) -> anyhow::Result<Option<Credentials>> {
    let blob: Option<Vec<u8>> = db
        .query_row("SELECT data FROM kv WHERE name='discord'", [], |row| {
            row.get(0)
        })
        .optional()?;
    blob.map(|bytes| Ok(serde_json::from_slice(&dpapi(&bytes, false)?)?))
        .transpose()
}

fn save(db: &Connection, credentials: &Credentials) -> anyhow::Result<()> {
    let blob = dpapi(&serde_json::to_vec(credentials)?, true)?;
    db.execute("INSERT OR REPLACE INTO kv VALUES ('discord',?1)", [blob])?;
    Ok(())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Status {
    Disabled,
    Waiting,
    Authorizing,
    Connected,
    Denied,
    Unavailable,
    Error,
}

#[derive(Clone, Default, Serialize)]
struct Voice {
    channel: Option<String>,
    mute: Option<bool>,
    deaf: Option<bool>,
    #[serde(skip)]
    call: Call,
    #[serde(skip)]
    volume: Option<u16>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Snapshot {
    status: Status,
    client_id: Option<String>,
    revision: u64,
    #[serde(flatten)]
    voice: Voice,
}

pub(crate) struct Integration {
    avatars: avatars::Cache,
    snapshot: Snapshot,
    changed: watch::Sender<()>,
    commands: Option<mpsc::Sender<Command>>,
}

impl Integration {
    pub fn new(db: &Connection) -> (Self, watch::Receiver<()>) {
        let (changed, changes) = watch::channel(());
        let (status, client_id) = match load(db) {
            // Only a new request from the editor may show a consent dialog.
            Ok(Some(c)) if c.token.is_none() => (Status::Denied, Some(c.client_id)),
            Ok(Some(c)) => (Status::Waiting, Some(c.client_id)),
            Ok(None) => (Status::Disabled, None),
            Err(_) => (Status::Error, None),
        };
        (
            Self {
                avatars: Default::default(),
                snapshot: Snapshot {
                    status,
                    client_id,
                    revision: 0,
                    voice: Voice::default(),
                },
                changed,
                commands: None,
            },
            changes,
        )
    }

    fn set_status(&mut self, status: Status) {
        self.avatars.clear();
        self.commands = None;
        self.snapshot.status = status;
        self.snapshot.voice = Voice::default();
        self.snapshot.revision += 1;
    }

    fn publish(&mut self, voice: Voice) {
        if self.snapshot.status != Status::Connected || self.snapshot.voice.controls_changed(&voice)
        {
            self.snapshot.status = Status::Connected;
            self.snapshot.revision += 1;
        }
        self.snapshot.voice = voice;
    }

    pub(crate) fn panel(&self) -> Value {
        let Voice {
            channel,
            mute,
            deaf,
            call,
            volume,
        } = &self.snapshot.voice;
        let mut state = json!({
            "status": self.snapshot.status,
            "revision": self.snapshot.revision,
            "channel": channel,
            "mute": mute,
            "deaf": deaf,
            "volume": volume,
            "username": call.identity.username,
            "guild": call.guild,
            "elapsed": call.joined.map(|joined| joined.elapsed().as_secs()),
            "members": call.members,
            "memberCount": call.members.len(),
            "ping": call.latency.ping,
            "averagePing": call.latency.average,
            "pings": call.latency.pings,
        });
        self.avatars.attach(call, &mut state);
        state
    }

    fn restart(&mut self, client_id: Option<String>) -> Json<Snapshot> {
        self.set_status(if client_id.is_some() {
            Status::Waiting
        } else {
            Status::Disabled
        });
        self.snapshot.client_id = client_id;
        self.changed.send_replace(());
        Json(self.snapshot.clone())
    }
}

type Error = (StatusCode, &'static str);
type Reply = Result<Json<Snapshot>, Error>;
const INVALID: Error = (
    StatusCode::BAD_REQUEST,
    "Проверьте Client ID и Client Secret",
);
const STORAGE: Error = (StatusCode::INTERNAL_SERVER_ERROR, "Ошибка профиля Discord");
const STALE: Error = (StatusCode::CONFLICT, "Состояние Discord изменилось");
const OFFLINE: Error = (StatusCode::SERVICE_UNAVAILABLE, "Нет ответа от Discord");

pub(crate) async fn status(State(app): State<App>) -> Json<Snapshot> {
    Json(app.data.lock().await.discord.snapshot.clone())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Settings {
    client_id: String,
    client_secret: String,
}

fn credentials(body: serde_json::Value, db: &Connection) -> Result<Credentials, Error> {
    if body.as_object().is_some_and(|o| o.is_empty()) {
        let mut saved = load(db).map_err(|_| STORAGE)?.ok_or(INVALID)?;
        saved.token = None;
        return Ok(saved);
    }
    let Settings {
        client_id,
        client_secret,
    } = serde_json::from_value(body).map_err(|_| INVALID)?;
    if !(15..=20).contains(&client_id.len())
        || !client_id.bytes().all(|c| c.is_ascii_digit())
        || client_id.parse::<u64>().is_err()
        || client_id.starts_with('0')
        || !(1..=256).contains(&client_secret.len())
        || !client_secret.bytes().all(|c| c.is_ascii_graphic())
    {
        return Err(INVALID);
    }
    Ok(Credentials {
        client_id,
        client_secret,
        token: None,
    })
}

pub(crate) async fn configure(
    State(app): State<App>,
    Json(body): Json<serde_json::Value>,
) -> Reply {
    let mut data = app.data.lock().await;
    let config = credentials(body, &data.db)?;
    save(&data.db, &config).map_err(|_| STORAGE)?;
    Ok(data.discord.restart(Some(config.client_id)))
}

pub(crate) async fn disconnect(State(app): State<App>) -> Reply {
    let mut data = app.data.lock().await;
    data.db
        .execute("DELETE FROM kv WHERE name='discord'", [])
        .map_err(|_| STORAGE)?;
    Ok(data.discord.restart(None))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Action {
    Mute,
    Deaf,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Change {
    action: Action,
    value: bool,
    revision: u64,
}

struct Command {
    request: Request,
    sent: Instant,
    reply: oneshot::Sender<Reply>,
}

enum Request {
    Editor(Change),
    Panel(discord_panel::PanelCommand),
}

impl Request {
    fn revision(&self) -> u64 {
        match self {
            Self::Editor(change) => change.revision,
            Self::Panel(command) => command.revision,
        }
    }
}

const QUEUE_TIMEOUT: Duration = Duration::from_secs(1);
const REPLY_TIMEOUT: Duration = Duration::from_secs(8);

async fn send_command(app: &App, request: Request) -> Reply {
    let sent = Instant::now();
    let (reply, result) = oneshot::channel();
    tokio::time::timeout_at(sent + REPLY_TIMEOUT, async {
        let data = app.data.lock().await;
        if sent.elapsed() >= QUEUE_TIMEOUT || request.revision() != data.discord.snapshot.revision {
            return Err(STALE);
        }
        if let Request::Panel(command) = &request {
            if !crate::desktop::unlocked()
                || !discord_panel::allowed(app, &data, command)
                || data.discord.snapshot.voice.panel_action(command).is_none()
            {
                return Err(STALE);
            }
        }
        data.discord
            .commands
            .as_ref()
            .ok_or(OFFLINE)?
            .try_send(Command {
                request,
                sent,
                reply,
            })
            .map_err(|_| STALE)?;
        drop(data);
        result.await.map_err(|_| OFFLINE)?
    })
    .await
    .map_err(|_| OFFLINE)?
}

pub(crate) async fn voice(State(app): State<App>, Json(change): Json<Change>) -> Reply {
    send_command(&app, Request::Editor(change)).await
}

pub(crate) async fn panel_command(app: App, command: discord_panel::PanelCommand) -> bool {
    send_command(&app, Request::Panel(command)).await.is_ok()
}

// A configuration change cancels all in-flight work, including a pending approval.
// Check the watch version under the same lock as the SQLite edit before every
// publication, so a late token refresh cannot recreate a deleted configuration.
struct Worker<'a> {
    app: &'a App,
    changes: &'a watch::Receiver<()>,
}

impl Worker<'_> {
    async fn data(&self) -> Result<tokio::sync::MutexGuard<'_, Data>, Status> {
        let data = self.app.data.lock().await;
        if self.changes.has_changed().unwrap_or(true) {
            return Err(Status::Disabled);
        }
        Ok(data)
    }

    async fn manage(&self) {
        let Ok(data) = self.data().await else { return };
        if data.discord.snapshot.status != Status::Waiting {
            return;
        }
        let Ok(Some(mut config)) = load(&data.db) else {
            return;
        };
        drop(data);
        let mut delay = 2;
        loop {
            let Err(failure) = self.session(&mut config).await else {
                return;
            };
            let Ok(mut data) = self.data().await else {
                return;
            };
            if data.discord.snapshot.status == Status::Connected {
                delay = 2;
            }
            data.discord.set_status(failure);
            drop(data);
            if !matches!(failure, Status::Waiting | Status::Unavailable) {
                return;
            }
            tokio::time::sleep(Duration::from_secs(delay)).await;
            delay = (delay * 2).min(30);
        }
    }
}

pub(crate) async fn run(
    app: App,
    mut changes: watch::Receiver<()>,
    mut stop: watch::Receiver<bool>,
) {
    loop {
        changes.borrow_and_update();
        let observer = changes.clone();
        let worker = Worker {
            app: &app,
            changes: &observer,
        };
        tokio::select! {
            biased;
            _ = stop.changed() => break,
            _ = changes.changed() => continue,
            _ = async { tokio::join!(worker.manage(), worker.load_avatars()); } => {}
        }
        tokio::select! {
            _ = stop.changed() => break,
            _ = changes.changed() => {}
        }
    }
}

#[cfg(test)]
mod tests;
