use crate::{
    controller::{Input, Request as MediaRequest},
    monitor::Metrics,
    profile::{self, Layout},
    App,
};
use axum::{
    extract::{
        ws::{Message, WebSocket},
        DefaultBodyLimit, Request, State, WebSocketUpgrade,
    },
    http::{header, HeaderMap, StatusCode, Uri},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use include_dir::{include_dir, Dir};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::time::{Duration, Instant};
use tokio::time::timeout;
static EDITOR: Dir = include_dir!("$CARGO_MANIFEST_DIR/../web/dist/editor");

type Error = (StatusCode, &'static str);
type Reply = Result<Json<Value>, Error>;
const FORBIDDEN: Error = (StatusCode::FORBIDDEN, "Нет доступа");
const BUSY: Error = (
    StatusCode::CONFLICT,
    "Подтвердите или отмените текущее сопряжение",
);
const STORAGE: Error = (
    StatusCode::INTERNAL_SERVER_ERROR,
    "Ошибка сохранения в SQLite",
);

pub struct Pending {
    hash: String,
    code: String,
    name: String,
    expires: Instant,
}

pub fn editor(app: App) -> Router {
    let private = Router::new()
        .route("/api/state", get(state))
        .route(
            "/api/discord",
            get(crate::discord::status)
                .post(crate::discord::configure)
                .delete(crate::discord::disconnect),
        )
        .route("/api/discord/voice", post(crate::discord::voice))
        .route("/api/publish", post(publish))
        .route("/api/approve", post(approve))
        .route("/api/revoke", post(revoke))
        .route_layer(middleware::from_fn_with_state(app.clone(), editor_auth));
    private
        .fallback(assets)
        .layer(DefaultBodyLimit::max(32768))
        .with_state(app)
}
pub fn phone(app: App) -> Router {
    Router::new()
        .route("/pair", post(pair))
        .route("/layout", get(layout))
        .route("/events", get(events))
        .layer(DefaultBodyLimit::max(2048))
        .with_state(app)
}
fn bearer(headers: &HeaderMap) -> Option<&str> {
    headers
        .get(header::AUTHORIZATION)?
        .to_str()
        .ok()?
        .strip_prefix("Bearer ")
}
fn phone_hash(headers: &HeaderMap) -> Result<String, Error> {
    let token = bearer(headers).ok_or(FORBIDDEN)?;
    Ok(hex::encode(Sha256::digest(token.as_bytes())))
}
async fn editor_auth(State(app): State<App>, req: Request, next: Next) -> Result<Response, Error> {
    let headers = req.headers();
    if headers.get(header::HOST).and_then(|v| v.to_str().ok()) != Some(app.host.as_str())
        || headers
            .get(header::ORIGIN)
            .is_some_and(|v| v.as_bytes() != format!("http://{}", app.host).as_bytes())
        || bearer(headers) != Some(app.admin.as_str())
    {
        return Err(FORBIDDEN);
    }
    if req.method() != "GET" && !crate::desktop::unlocked() {
        return Err(FORBIDDEN);
    }
    let mut res = next.run(req).await;
    res.headers_mut()
        .insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    Ok(res)
}
async fn assets(uri: Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    let Some(file) = EDITOR.get_file(if path.is_empty() { "index.html" } else { path }) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let mime = match path.rsplit('.').next().unwrap_or("") {
        "js" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "svg" => "image/svg+xml",
        "woff2" => "font/woff2",
        "png" => "image/png",
        "ico" => "image/x-icon",
        _ => "text/html; charset=utf-8",
    };
    ([(header::CONTENT_TYPE,mime),(header::CACHE_CONTROL,"no-store"),(header::X_CONTENT_TYPE_OPTIONS,"nosniff"),
      (header::CONTENT_SECURITY_POLICY,"default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'"),
      (header::REFERRER_POLICY,"no-referrer")],file.contents()).into_response()
}
async fn state(State(app): State<App>) -> Json<Value> {
    let mut s = app.data.lock().await;
    if s.paired.is_none() && !s.active() {
        let _ = app.wake.try_send(());
    }
    s.last_editor = Some(Instant::now());
    let pending = s
        .pending
        .as_ref()
        .filter(|p| p.expires > Instant::now())
        .map(|p| json!({"code":p.code,"name":p.name}));
    Json(
        json!({"layout":s.layout,"metrics":*app.metrics.borrow(),"adb":s.adb,"paired":s.paired.is_some(),"connected":s.connected,"pending":pending,
            "panelProtocol":s.panel_protocol,"panelVisible":s.viewport.as_ref().map(|v|v.visible),
            "discord":s.discord.panel(),
            "media":*app.controller.state.borrow(),"catalog":crate::catalog::all().map(|d|d.wire()).collect::<Vec<_>>()}),
    )
}
async fn publish(State(app): State<App>, Json(mut layout): Json<Layout>) -> Reply {
    if !layout.valid() {
        return Err((StatusCode::BAD_REQUEST, "Некорректная карточка"));
    }
    let mut s = app.data.lock().await;
    if s.layout.version != layout.version {
        return Err((StatusCode::CONFLICT, "Обновите страницу. Макет уже изменён"));
    }
    let required = layout.protocol();
    if s.panel_protocol.is_some_and(|p| p < required) {
        return Err(upgrade(required));
    }
    layout.version += 1;
    profile::publish(&mut s.db, &layout).map_err(|_| STORAGE)?;
    app.metrics.send_replace(None);
    app.controller.state.send_replace(None);
    app.version.send_replace(layout.version);
    // A background phone cannot acknowledge a new viewport before resuming.
    if s.viewport.as_ref().is_some_and(|v| v.visible) {
        s.viewport = None;
    }
    s.layout = layout;
    let _ = app.wake.try_send(());
    Ok(Json(json!({"version":s.layout.version})))
}
#[derive(Deserialize)]
struct Pair {
    token: String,
    name: String,
}

async fn pair(
    State(app): State<App>,
    headers: HeaderMap,
    Json(pair): Json<Pair>,
) -> Result<StatusCode, Error> {
    if headers.contains_key(header::ORIGIN) || !crate::desktop::unlocked() {
        return Err(FORBIDDEN);
    }
    if pair.token.len() != 64
        || !pair.token.bytes().all(|b| b.is_ascii_hexdigit())
        || pair.name.trim().is_empty()
        || pair.name.chars().count() > 64
        || pair.name.chars().any(char::is_control)
    {
        return Err((StatusCode::BAD_REQUEST, "Некорректный запрос"));
    }
    let hash = hex::encode(Sha256::digest(pair.token.as_bytes()));
    let mut s = app.data.lock().await;
    if s.paired.as_ref() == Some(&hash) {
        return Ok(StatusCode::OK);
    }
    if s.paired.is_some() {
        return Err(BUSY);
    }
    if let Some(p) = s.pending.as_ref().filter(|p| p.expires > Instant::now()) {
        return if p.hash == hash {
            Ok(StatusCode::ACCEPTED)
        } else {
            Err(BUSY)
        };
    }
    let digest = Sha256::new()
        .chain_update(&app.cert)
        .chain_update(pair.token.as_bytes())
        .finalize();
    s.pending = Some(Pending {
        hash,
        code: hex::encode_upper(&digest[..4]),
        name: pair.name,
        expires: Instant::now() + Duration::from_secs(90),
    });
    Ok(StatusCode::ACCEPTED)
}
#[derive(Deserialize)]
struct Approval {
    code: String,
}
async fn approve(State(app): State<App>, Json(req): Json<Approval>) -> Reply {
    let mut s = app.data.lock().await;
    let p = s
        .pending
        .as_ref()
        .filter(|p| p.code == req.code && p.expires > Instant::now())
        .ok_or(FORBIDDEN)?;
    let hash = p.hash.clone();
    s.db.execute("INSERT INTO kv(name,data) VALUES('pair',?1)", [&hash])
        .map_err(|_| STORAGE)?;
    s.paired = Some(hash);
    let _ = app.wake.try_send(());
    s.pending = None;
    Ok(Json(json!({})))
}
async fn revoke(State(app): State<App>) -> Reply {
    let mut s = app.data.lock().await;
    s.db.execute("DELETE FROM kv WHERE name='pair'", [])
        .map_err(|_| STORAGE)?;
    s.paired = None;
    s.pending = None;
    s.connected = false;
    s.panel_protocol = None;
    s.viewport = None;
    let _ = app.wake.try_send(());
    app.session.send_modify(|n| *n += 1);
    Ok(Json(json!({})))
}
const PROTOCOL_HEADER: &str = "x-phonebox-protocol";

fn upgrade(required: u8) -> Error {
    let message = if required == 6 {
        "Для карточек Discord обновите APK до версии с протоколом 6"
    } else if required == 5 {
        "Для этого макета обновите APK до 0.5"
    } else {
        "Для этого макета обновите APK до 0.4"
    };
    (StatusCode::UPGRADE_REQUIRED, message)
}

fn protocol(headers: &HeaderMap) -> u8 {
    match headers.get(PROTOCOL_HEADER).and_then(|v| v.to_str().ok()) {
        Some("6") => 6,
        Some("5") => 5,
        Some("4") => 4,
        Some("3") => 3,
        Some("2") => 2,
        _ => 1,
    }
}
async fn layout(State(app): State<App>, headers: HeaderMap) -> Result<impl IntoResponse, Error> {
    let hash = phone_hash(&headers)?;
    let s = app.data.lock().await;
    if s.paired.as_ref() != Some(&hash) {
        return Err(FORBIDDEN);
    }
    let required = s.layout.protocol();
    if protocol(&headers) < required {
        return Err(upgrade(required));
    }
    Ok((
        // APK 0.5 only recognises "5" and otherwise falls back to 4.
        [
            ("cache-control", "no-store"),
            (
                PROTOCOL_HEADER,
                if protocol(&headers) >= 6 { "6" } else { "5" },
            ),
        ],
        Json(s.layout.clone()),
    ))
}

async fn events(
    State(app): State<App>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Result<Response, Error> {
    if headers.contains_key(header::ORIGIN) {
        return Err(FORBIDDEN);
    }
    let hash = phone_hash(&headers)?;
    let panel_protocol = protocol(&headers);
    let s = app.data.lock().await;
    if s.paired.as_ref() != Some(&hash) {
        return Err(FORBIDDEN);
    }
    let required = s.layout.protocol();
    if panel_protocol < required {
        return Err(upgrade(required));
    }
    drop(s);
    Ok(ws
        .max_message_size(4096)
        .max_frame_size(4096)
        .on_upgrade(move |socket| stream(app.clone(), hash, socket, panel_protocol)))
}
fn reading(m: Option<Metrics>) -> Option<Message> {
    m.map(|metrics| {
        Message::Text(
            json!({"type":"metrics","metrics":metrics})
                .to_string()
                .into(),
        )
    })
}
fn revision(v: u64) -> Message {
    Message::Text(json!({"type":"layout","version":v}).to_string().into())
}
fn ack(id: u64, ok: bool) -> Message {
    Message::Text(json!({"type":"ack","id":id,"ok":ok}).to_string().into())
}

type Frames = tokio::sync::watch::Receiver<Vec<u8>>;
async fn next_frame(frames: &mut Option<Frames>) -> Option<Message> {
    let Some(rx) = frames.as_mut() else {
        return std::future::pending().await;
    };
    if rx.changed().await.is_err() {
        *frames = None;
        return None;
    }
    Some(Message::Binary(rx.borrow_and_update().clone().into()))
}

async fn stream(app: App, hash: String, mut socket: WebSocket, panel_protocol: u8) {
    // Subscribe before waking the sampler: static sources only emit once.
    let mut metrics = app.metrics.subscribe();
    let (mut generation, id) = {
        let mut s = app.data.lock().await;
        if s.paired.as_ref() != Some(&hash) || panel_protocol < s.layout.protocol() {
            return;
        }
        app.session.send_modify(|n| *n += 1);
        s.connected = true;
        s.panel_protocol = Some(panel_protocol);
        s.viewport = None;
        let _ = app.wake.try_send(());
        (app.session.subscribe(), *app.session.borrow())
    };
    let mut version = app.version.subscribe();
    let mut media = app.controller.state.subscribe();
    media.mark_changed();
    let mut frames = None;
    let mut visible_version = None;
    let mut discord_visible = false;
    let mut discord_last = None;
    let mut discord_tick = tokio::time::interval(Duration::from_millis(150));
    discord_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let (reply, mut acks) = tokio::sync::mpsc::channel(8);
    let mut previous = 0;
    let mut command_time = None;
    let mut ping = tokio::time::interval(Duration::from_secs(8));
    let mut pong = Instant::now();
    let mut msg = Some(revision(*version.borrow_and_update()));
    let reports_visibility = panel_protocol >= 4;
    loop {
        if let Some(m) = msg {
            if *generation.borrow() != id
                || !matches!(
                    timeout(Duration::from_secs(3), socket.send(m)).await,
                    Ok(Ok(()))
                )
            {
                break;
            }
        }
        msg = tokio::select! {
            _=generation.changed()=>break,
            _=version.changed()=>{
                discord_visible = false;
                discord_last = None;
                if !app.data.lock().await.layout.has("media.spectrum") ||
                    (reports_visibility && visible_version!=Some(*app.version.borrow())) {frames=None;}
                Some(revision(*version.borrow_and_update()))
            },
            Some((id,ok))=acks.recv()=>Some(ack(id,ok)),
            _=discord_tick.tick(), if discord_visible=>{
                let data=app.data.lock().await;
                let next=crate::discord_panel::frame(&data,visible_version);
                if next==discord_last {None} else {
                    discord_last=next.clone();
                    next.map(|text|Message::Text(text.into()))
                }
            },
            _=media.changed(), if panel_protocol>=3 && (!reports_visibility || visible_version==Some(*app.version.borrow()))=>{
                media.borrow_and_update().as_ref().map(|state|Message::Text(
                    json!({"type":"media","media":state}).to_string().into()
                ))
            },
            frame=next_frame(&mut frames), if !reports_visibility || visible_version==Some(*app.version.borrow())=>frame,
            _=metrics.changed(), if !reports_visibility || visible_version==Some(*app.version.borrow())=>reading(metrics.borrow_and_update().clone()),
            _=ping.tick()=>{
                if pong.elapsed()>Duration::from_secs(25){break}
                Some(Message::Ping(Default::default()))
            },
            r=socket.recv()=>match r{
                Some(Ok(Message::Pong(_)))=>{pong=Instant::now();None},
                Some(Ok(Message::Ping(_)))=>None,
                Some(Ok(Message::Text(text))) if panel_protocol>=3 && text.len()<=1024=>{
                    match serde_json::from_str::<Input>(&text) {
                        Ok(Input::Visibility{version:shown,visible,cards}) if reports_visibility=>{
                            let mut s=app.data.lock().await;
                            if *generation.borrow()!=id {break}
                            let count=cards.len();
                            let ids=cards.into_iter().collect::<std::collections::BTreeSet<_>>();
                            if s.layout.version==shown && count==ids.len() && count<=12 &&
                                ids.iter().all(|key|s.layout.all_cards().any(|c|c.id==*key)){
                                let last=s.viewport.take().unwrap_or_default();
                                s.viewport=Some(crate::schedule::Viewport{visible,cards:if visible{ids}else{last.cards}});
                                visible_version=visible.then_some(shown);
                                discord_visible=panel_protocol>=6 && crate::discord_panel::visible(&s);
                                discord_last=None;
                                if !visible {frames=None;} else {media.mark_changed();}
                                let _=app.wake.try_send(());
                            }
                            None
                        }
                        Ok(Input::Visibility{..})=>None,
                        Ok(Input::Spectrum{visible})=>{
                            if !visible {frames=None;}
                            else if frames.is_none() && (!reports_visibility || visible_version==Some(*app.version.borrow())) && app.data.lock().await.layout.has("media.spectrum")
                                && *generation.borrow()==id {
                                frames=Some(crate::spectrum::subscribe());
                            }
                            None
                        }
                        Ok(Input::Discord{id:serial,version,card,revision,action,target,value})=>{
                            let fresh=serial>previous && serial<=9_007_199_254_740_991;
                            if fresh {previous=serial;}
                            let cmd=crate::discord_panel::PanelCommand{session:id,version,card,revision,action,target,value};
                            let permit=fresh && discord_visible && visible_version==Some(version)
                                && command_time.is_none_or(|t:Instant|t.elapsed()>=Duration::from_millis(30));
                            if permit {
                                command_time=Some(Instant::now());
                                let app=app.clone();
                                let reply=reply.clone();
                                tokio::spawn(async move {
                                    let ok=crate::discord::panel_command(app,cmd).await;
                                    let _=reply.try_send((serial,ok));
                                });
                                None
                            } else {Some(ack(serial,false))}
                        }
                        Ok(input @ Input::Command{id:serial,..})=>{
                            let now=Instant::now();
                            let fresh=serial>previous && serial<=9_007_199_254_740_991;
                            if fresh {previous=serial;}
                            let permit=fresh && command_time.is_none_or(|t:Instant|t.elapsed()>=Duration::from_millis(30));
                            let request=MediaRequest{session:id,received:now,input,reply:reply.clone()};
                            if permit && app.controller.commands.try_send(request).is_ok(){
                                command_time=Some(now);
                                None
                            } else {Some(ack(serial,false))}
                        },
                        Err(_)=>None
                    }
                },
                _=>break
            }
        }
    }
    let mut s = app.data.lock().await;
    if *app.session.borrow() == id {
        s.connected = false;
        s.panel_protocol = None;
        s.viewport = None;
        let _ = app.wake.try_send(());
    }
}
