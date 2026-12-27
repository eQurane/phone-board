use crate::{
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
        .route("/api/publish", post(publish))
        .route("/api/approve", post(approve))
        .route("/api/revoke", post(revoke))
        .route_layer(middleware::from_fn_with_state(app.clone(), editor_auth));
    private
        .fallback(assets)
        .layer(DefaultBodyLimit::max(16384))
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
    s.last_editor = Some(Instant::now());
    let pending = s
        .pending
        .as_ref()
        .filter(|p| p.expires > Instant::now())
        .map(|p| json!({"code":p.code,"name":p.name}));
    Json(
        json!({"layout":s.layout,"metrics":*app.metrics.borrow(),"adb":s.adb,"paired":s.paired.is_some(),"connected":s.connected,"pending":pending,
            "panelProtocol":s.panel_protocol,"catalog":crate::catalog::all().collect::<Vec<_>>()}),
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
    if s.panel_protocol == Some(1) && layout.needs_v2() {
        return Err(UPGRADE);
    }
    layout.version += 1;
    profile::publish(&mut s.db, &layout).map_err(|_| STORAGE)?;
    app.metrics.send_replace(None);
    app.version.send_replace(layout.version);
    s.layout = layout;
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
    app.session.send_modify(|n| *n += 1);
    Ok(Json(json!({})))
}
const UPGRADE: Error = (
    StatusCode::UPGRADE_REQUIRED,
    "Для новых метрик обновите APK до 0.2",
);
fn protocol(headers: &HeaderMap) -> u8 {
    if headers.get("x-phonebox-protocol").is_some_and(|h| h == "2") {
        2
    } else {
        1
    }
}
async fn layout(State(app): State<App>, headers: HeaderMap) -> Result<impl IntoResponse, Error> {
    let hash = phone_hash(&headers)?;
    let s = app.data.lock().await;
    if s.paired.as_ref() != Some(&hash) {
        return Err(FORBIDDEN);
    }
    if protocol(&headers) == 1 && s.layout.needs_v2() {
        return Err(UPGRADE);
    }
    Ok((
        [(header::CACHE_CONTROL, "no-store")],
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
    if panel_protocol == 1 && s.layout.needs_v2() {
        return Err(UPGRADE);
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
async fn stream(app: App, hash: String, mut socket: WebSocket, panel_protocol: u8) {
    let (mut generation, id) = {
        let mut s = app.data.lock().await;
        if s.paired.as_ref() != Some(&hash) || (panel_protocol == 1 && s.layout.needs_v2()) {
            return;
        }
        app.session.send_modify(|n| *n += 1);
        s.connected = true;
        s.panel_protocol = Some(panel_protocol);
        (app.session.subscribe(), *app.session.borrow())
    };
    let mut version = app.version.subscribe();
    let mut metrics = app.metrics.subscribe();
    let mut ping = tokio::time::interval(Duration::from_secs(8));
    let mut pong = Instant::now();
    let mut msg = Some(revision(*version.borrow_and_update()));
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
            _=version.changed()=>Some(revision(*version.borrow_and_update())),
            _=metrics.changed()=>reading(metrics.borrow_and_update().clone()),
            _=ping.tick()=>{
                if pong.elapsed()>Duration::from_secs(25){break}
                Some(Message::Ping(Default::default()))
            },
            r=socket.recv()=>match r{
                Some(Ok(Message::Pong(_)))=>{pong=Instant::now();None},
                Some(Ok(Message::Ping(_)))=>None,
                _=>break
            }
        }
    }
    let mut s = app.data.lock().await;
    if *app.session.borrow() == id {
        s.connected = false;
        s.panel_protocol = None;
    }
}
