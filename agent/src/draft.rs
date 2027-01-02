use crate::{
    panel_screen::Orientation,
    profile::{widgets::Widget, Layout, MAX_LAYOUT_BYTES},
    App,
};
use axum::{
    extract::{
        ws::{Message, WebSocket},
        State, WebSocketUpgrade,
    },
    http::{header, HeaderMap, StatusCode},
    response::Response,
};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::{sync::watch, time::timeout};

// A work in progress can contain incomplete fields (e.g. an empty process name).
// Use the wire types, but only enforce publication rules when publishing.
#[derive(Serialize, Deserialize)]
pub(crate) struct Draft {
    pub(crate) layout: Layout,
    view: Orientation,
    pages: HashMap<String, String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    widget: Option<WidgetDraft>,
}

#[derive(Serialize, Deserialize)]
struct WidgetDraft {
    initial: Widget,
    current: Widget,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Saved {
    draft: Draft,
    saved_at: u64,
}

impl Saved {
    pub fn legacy_rotation(&self) -> crate::profile::Orientation {
        self.draft.layout.orientation.clone()
    }

    pub fn resources(&self) -> impl Iterator<Item = &str> {
        self.draft.layout.all_resources().chain(
            self.draft
                .widget
                .iter()
                .flat_map(|widget| widget.current.all_resources()),
        )
    }
}

pub fn read(db: &Connection) -> anyhow::Result<Option<Saved>> {
    let data: Option<Vec<u8>> = db
        .query_row("SELECT data FROM kv WHERE name='draft'", [], |r| r.get(0))
        .optional()?;
    data.map(|bytes| Ok(serde_json::from_slice(&bytes)?))
        .transpose()
}

pub(crate) fn save(db: &Connection, mut draft: Draft) -> anyhow::Result<u64> {
    anyhow::ensure!(crate::desktop::unlocked());
    draft.layout.take_legacy_rotation();
    let saved_at = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis() as u64;
    db.execute(
        "INSERT OR REPLACE INTO kv VALUES ('draft',?1)",
        [serde_json::to_vec(&Saved { draft, saved_at })?],
    )?;
    Ok(saved_at)
}

pub async fn connect(
    State(app): State<App>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Result<Response, StatusCode> {
    if headers
        .get(header::HOST)
        .is_none_or(|v| v != app.host.as_str())
        || headers
            .get(header::ORIGIN)
            .is_none_or(|v| v != format!("http://{}", app.host).as_str())
    {
        return Err(StatusCode::FORBIDDEN);
    }
    Ok(ws
        .max_message_size(8 * MAX_LAYOUT_BYTES)
        .on_upgrade(move |socket| session(app, socket)))
}

async fn send(socket: &mut WebSocket, value: Value) -> bool {
    socket
        .send(Message::Text(value.to_string().into()))
        .await
        .is_ok()
}

#[derive(Default)]
pub struct Editors {
    next_id: u64,
    owner: Option<u64>,
    generation: u64,
    requested: Option<u64>,
    failure: Option<(u64, &'static str)>,
    changes: watch::Sender<()>,
}

impl Editors {
    fn assign(&mut self, owner: Option<u64>) {
        self.generation += 1;
        self.owner = owner;
        self.requested = None;
        self.failure = None;
        self.changes.send_replace(());
    }

    fn join(&mut self) -> (u64, watch::Receiver<()>) {
        self.next_id += 1;
        if self.owner.is_none() {
            self.assign(Some(self.next_id));
        }
        (self.next_id, self.changes.subscribe())
    }

    fn leave(&mut self, id: u64) {
        if self.owner == Some(id) {
            let waiting = self.requested;
            self.assign(None);
            // A disconnected writer cannot confirm a handoff. Require an explicit
            // decision to resume from the last durable snapshot.
            self.failure = waiting.map(|tab| {
                (
                    tab,
                    "Передача прервана. Доступен последний сохранённый черновик.",
                )
            });
        } else if self.requested == Some(id) {
            self.requested = None;
            self.changes.send_replace(());
        }
    }

    fn fail_transfer(&mut self) {
        self.failure = self
            .requested
            .take()
            .map(|tab| (tab, "Прежняя вкладка не смогла сохранить черновик"));
        self.changes.send_replace(());
    }

    pub fn check(&self, headers: &HeaderMap) -> Result<(), (StatusCode, &'static str)> {
        let supplied = headers.get("x-editor-generation");
        if self.owner.is_none() && supplied.is_none()
            || self.owner.is_some()
                && supplied.is_some_and(|v| v == self.generation.to_string().as_str())
        {
            return Ok(());
        }
        Err((StatusCode::CONFLICT, "Редактирование в другой вкладке"))
    }
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum Command {
    Preview(crate::live::Request),
    Take,
    Save {
        generation: u64,
        draft: Draft,
        transfer: Option<u64>,
    },
}

// The socket identifies the tab. A fresh generation also fences delayed writes
// if ownership moves away and back to that same tab.
impl Editors {
    fn command(
        &mut self,
        db: &Connection,
        id: u64,
        command: Result<Command, serde_json::Error>,
    ) -> Option<Value> {
        match command {
            Ok(Command::Take) => {
                if self.owner.is_none() {
                    self.assign(Some(id));
                } else if self.owner != Some(id) && self.requested.is_none() {
                    self.requested = Some(id);
                    self.failure = None;
                    self.changes.send_replace(());
                } else {
                    return Some(json!({"type":"busy"}));
                }
                None
            }
            Ok(Command::Save {
                generation,
                draft,
                transfer,
            }) if self.owner == Some(id) && self.generation == generation => {
                let saved = save(db, draft).ok();
                if saved.is_none() && self.requested.is_some() {
                    self.fail_transfer();
                } else if transfer.is_some() && transfer == self.requested {
                    self.assign(transfer);
                } else if saved.is_some() {
                    self.changes.send_replace(());
                }
                Some(json!({"type":"saved","savedAt":saved}))
            }
            Err(_) if self.owner == Some(id) && self.requested.is_some() => {
                self.fail_transfer();
                Some(json!({"type":"saved","savedAt":null}))
            }
            _ => Some(json!({"type":"saved","savedAt":null})),
        }
    }
}

async fn session(app: App, mut socket: WebSocket) {
    // Browser WebSockets cannot set Authorization. Keep the editor token out of the URL.
    let Ok(Some(Ok(Message::Text(token)))) = timeout(Duration::from_secs(5), socket.recv()).await
    else {
        return;
    };
    if token.as_str() != app.admin {
        return;
    }
    let (id, mut changes) = app.data.lock().await.editors.join();
    changes.mark_changed();
    let mut generation = None;
    let mut ping = tokio::time::interval(Duration::from_secs(8));
    let mut pong = std::time::Instant::now();
    loop {
        let response = tokio::select! {
            _ = ping.tick() => {
                if pong.elapsed() > Duration::from_secs(25)
                    || !matches!(timeout(Duration::from_secs(3),socket.send(Message::Ping(Default::default()))).await,Ok(Ok(()))) {
                    break;
                }
                continue
            }
            _ = changes.changed() => {
                let s = app.data.lock().await;
                changes.borrow_and_update();
                let editors = &s.editors;
                let current = (editors.owner == Some(id)).then_some(editors.generation);
                if current.is_some() && generation == current {
                    Some(json!({"type":"request","transfer":editors.requested}))
                } else {
                    generation = current;
                    let Ok(mut saved) = read(&s.db) else { break };
                    if let Some(saved) = &mut saved {
                        saved.draft.layout.take_legacy_rotation();
                    }
                    let error = editors.failure.filter(|(tab,_)| *tab == id).map(|(_,message)| message);
                    Some(json!({"type":"open","published":s.layout,"saved":saved,"generation":current,
                        "transfer":editors.requested,"error":error}))
                }
            }
            message = socket.recv() => match message {
                Some(Ok(Message::Text(text))) => {
                    let mut s = app.data.lock().await;
                    match serde_json::from_str(&text) {
                        Ok(Command::Preview(request)) => Some(if s.editors.owner == Some(id)
                            && s.editors.generation == request.generation {
                            crate::live::edit(&app, &mut s, request)
                        } else { json!({"type":"preview","error":"Редактирование в другой вкладке"}) }),
                        command => {
                            let crate::Data { editors, db, live, layout, .. } = &mut *s;
                            let before = editors.owner;
                            let result = editors.command(db,id,command);
                            if before != editors.owner { live.finish(&app, layout.version); }
                            result
                        }
                    }
                }
                Some(Ok(Message::Pong(_))) => { pong = std::time::Instant::now(); continue },
                Some(Ok(Message::Ping(_))) => continue,
                _ => break,
            }
        };
        if let Some(value) = response {
            if !matches!(
                timeout(Duration::from_secs(5), send(&mut socket, value)).await,
                Ok(true)
            ) {
                break;
            }
        }
    }
    let mut s = app.data.lock().await;
    if s.editors.owner == Some(id) {
        let version = s.layout.version;
        s.live.finish(&app, version);
    }
    s.editors.leave(id);
}
