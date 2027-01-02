use crate::{
    controller::{Input, Request as MediaRequest},
    monitor::Metrics,
    panel_screen::Orientation,
    profile::resources::{self, Resource},
    profile::widgets::Library,
    profile::{self, Layout, MAX_LAYOUT_BYTES},
    App, Data,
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
mod packages;
mod storage;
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
const MAX_REQUEST_BYTES: usize = 1024;
// 24 card IDs of 47 ASCII characters plus JSON framing and the version.
const MAX_VISIBILITY_BYTES: usize = 1344;
const MAX_VISIBLE_CARDS: usize = 24;

pub struct Pending {
    hash: String,
    code: String,
    name: String,
    expires: Instant,
}

pub fn editor(app: App) -> Router {
    let private = Router::new()
        .route("/api/state", get(state))
        .route("/api/storage", get(storage::inspect).post(storage::apply))
        .route("/api/packages/export", post(packages::export))
        .route("/api/packages/check", post(packages::check).layer(DefaultBodyLimit::max(packages::LIMIT)))
        .route("/api/packages/import", post(packages::import).layer(DefaultBodyLimit::max(2 * packages::LIMIT)))
        .route("/api/history", get(history))
        .route("/api/history/{version}", get(snapshot))
        .route(
            "/api/resources",
            post(upload).layer(DefaultBodyLimit::max(resources::MAX_BYTES)),
        )
        .route("/api/resources/{id}", get(editor_resource))
        .route("/api/resources/remove", post(remove_resource))
        .route(
            "/api/library",
            get(library)
                .post(save_library)
                .layer(DefaultBodyLimit::max(8 * MAX_LAYOUT_BYTES)),
        )
        .route(
            "/api/publish",
            post(publish).layer(DefaultBodyLimit::max(MAX_LAYOUT_BYTES)),
        )
        .route("/api/dismiss-migration", post(dismiss_migration))
        .route("/api/retry-delivery", post(retry_delivery))
        .route("/api/open-page", post(open_page))
        .route(
            "/api/discord",
            get(crate::discord::status)
                .post(crate::discord::configure)
                .delete(crate::discord::disconnect),
        )
        .route("/api/discord/voice", post(crate::discord::voice))
        .route("/api/approve", post(approve))
        .route("/api/editor-settings", post(editor_settings))
        .route("/api/panel-settings", post(panel_settings))
        .route("/api/windows", post(windows_settings))
        .route("/api/usb/settings", post(usb_settings))
        .route("/api/usb/tools", post(usb_tools))
        .route(
            "/api/usb/apk",
            post(usb_apk).layer(DefaultBodyLimit::max(64 * 1024 * 1024)),
        )
        .route("/api/behavior", post(behavior))
        .route("/api/revoke", post(revoke))
        .route_layer(middleware::from_fn_with_state(app.clone(), editor_auth));
    private
        .route("/api/draft", get(crate::draft::connect))
        .fallback(assets)
        .layer(DefaultBodyLimit::max(32768))
        .with_state(app)
}
pub fn phone(app: App) -> Router {
    Router::new()
        .route("/pair", post(pair))
        .route("/layout", get(layout))
        .route("/live/{version}", get(live_layout))
        .route("/resources/{id}", get(panel_resource))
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
    if *app.erased.borrow() { return Err(FORBIDDEN); }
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
      (header::CONTENT_SECURITY_POLICY,"default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' blob:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'"),
      (header::REFERRER_POLICY,"no-referrer")],file.contents()).into_response()
}
async fn usb_apk(
    State(app): State<App>,
    axum::extract::Query(device): axum::extract::Query<crate::usb::Device>,
    apk: axum::body::Bytes,
) -> Reply {
    app.usb
        .as_ref()
        .ok_or(FORBIDDEN)?
        .install(device, &apk)
        .await
        .map_err(|reason| (StatusCode::CONFLICT, reason))?;
    Ok(Json(json!({})))
}

async fn usb_tools(State(app): State<App>) -> Reply {
    app.usb
        .as_ref()
        .ok_or(FORBIDDEN)?
        .prepare(&app)
        .await
        .map_err(|reason| (StatusCode::CONFLICT, reason))?;
    Ok(Json(json!({})))
}

async fn editor_settings(
    State(app): State<App>,
    headers: HeaderMap,
    Json(values): Json<crate::panel_settings::EditorSettings>,
) -> Reply {
    let mut data = editing(&app, &headers).await?;
    values.save(&data.db).map_err(|_| STORAGE)?;
    data.editor_settings = values;
    Ok(Json(json!(values)))
}

fn update_shortcut(app: &App, enabled: bool) -> Result<(), Error> {
    if app.headless && app.test_dir.is_none() {
        return Err(FORBIDDEN);
    }
    crate::startup::shortcut(app.test_dir.as_deref(), enabled)
        .map_err(|_| (StatusCode::CONFLICT, "Не удалось изменить Phone Board.lnk. Проверьте права и наличие чужого ярлыка в автозагрузке."))
}

async fn windows_settings(
    State(app): State<App>,
    Json(settings): Json<crate::startup::Settings>,
) -> Reply {
    let mut data = app.data.lock().await;
    let previous = data.windows;
    let changed = previous.autostart != settings.autostart;
    if changed {
        update_shortcut(&app, settings.autostart)?;
    }
    if settings.save(&data.db).is_err() {
        if changed {
            let _ = crate::startup::shortcut(app.test_dir.as_deref(), previous.autostart);
        }
        return Err(STORAGE);
    }
    data.windows = settings;
    Ok(Json(json!(settings)))
}

async fn panel_settings(
    State(app): State<App>,
    Json(values): Json<crate::panel_settings::Settings>,
) -> Reply {
    if !values.valid() {
        return Err((
            StatusCode::BAD_REQUEST,
            "Проверьте диапазоны настроек экрана",
        ));
    }
    let mut data = app.data.lock().await;
    let next = data.panel_settings.updated(values);
    next.save(&data.db).map_err(|_| STORAGE)?;
    data.panel_settings = next;
    data.settings_changed.send_replace(());
    Ok(Json(json!(data.panel_settings)))
}

async fn usb_settings(State(app): State<App>, Json(settings): Json<crate::usb::Settings>) -> Reply {
    let mut data = app.data.lock().await;
    settings.save(&data.db).map_err(|_| STORAGE)?;
    data.usb_settings = settings;
    Ok(Json(json!(settings)))
}

async fn state(State(app): State<App>, uri: Uri) -> Json<Value> {
    let mut s = app.data.lock().await;
    if s.paired.is_none() && !s.active() {
        let _ = app.wake.try_send(());
    }
    s.last_editor = Some(Instant::now());
    if uri.query() == Some("media=1") {
        s.media_preview = s.last_editor;
    }
    let mut metrics = match app.metrics.borrow().clone() {
        Some(mut snapshot) => {
            snapshot.values.extend(s.background_readings.clone());
            snapshot
        }
        None => crate::monitor::Sampler::snapshot(Default::default()),
    };
    // The editor can preview Windows time before publication or while USB is disconnected.
    if !metrics
        .values
        .get("pc.clock:time")
        .is_some_and(|v| v["value"].is_string())
    {
        crate::monitor::pc_clock(&mut metrics.values);
    }
    let panel = &s.panel_layout().dashboards;
    let pending = s
        .pending
        .as_ref()
        .filter(|p| p.expires > Instant::now())
        .map(|p| json!({"code":p.code,"name":p.name}));
    Json(
        json!({"layout":s.layout,"metrics":metrics,"adb":s.usb.message,"usb":s.usb,"paired":s.paired.is_some(),"connected":s.connected,"pending":pending,
            "editorSettings":s.editor_settings, "behavior":s.behavior.state(),"panelSettings": s.panel_settings, "usbSettings": s.usb_settings, "windows": s.windows,
            "panelPages":s.streaming().then(||json!({
                "portrait":panel.portrait.pages.iter().map(|p|&p.id).collect::<Vec<_>>(),
                "landscape":panel.landscape.pages.iter().map(|p|&p.id).collect::<Vec<_>>()
            })),
            "live":s.live,"panelMinutes":s.panel_layout().monitoring.minutes,"delivery":s.delivery,"migrationNotice":s.migration_notice,"upgradeRequired":s.upgrade_required(),
            "panelProtocol":s.connected.then_some(PANEL_PROTOCOL),"panelVisible":s.viewport.as_ref().map(|v|v.visible),"screen":s.screen,
            "panelSession":s.connected.then(|| *app.session.borrow()),
            "discord":s.discord.panel(),
            "media":*app.controller.state.borrow(),"catalog":crate::catalog::all().map(|d|d.wire()).collect::<Vec<_>>()}),
    )
}
async fn history(State(app): State<App>) -> Reply {
    Ok(Json(json!(
        profile::history(&app.data.lock().await.db).map_err(|_| STORAGE)?
    )))
}

async fn snapshot(
    State(app): State<App>,
    axum::extract::Path(version): axum::extract::Path<u64>,
) -> Reply {
    let layout = profile::snapshot(&app.data.lock().await.db, version)
        .map_err(|_| STORAGE)?
        .ok_or((StatusCode::NOT_FOUND, "Публикация больше не доступна"))?;
    Ok(Json(json!(layout)))
}

async fn library(State(app): State<App>) -> Reply {
    Ok(Json(json!(
        Library::read(&app.data.lock().await.db).map_err(|_| STORAGE)?
    )))
}

const STALE: Error = (
    StatusCode::CONFLICT,
    "Библиотека изменена в другой вкладке. Откройте её заново",
);
const MISSING: Error = (StatusCode::NOT_FOUND, "Ресурс не найден");

#[derive(Deserialize)]
struct Upload {
    revision: u64,
    name: String,
}

async fn editing<'a>(
    app: &'a App,
    headers: &HeaderMap,
) -> Result<tokio::sync::MutexGuard<'a, Data>, Error> {
    let data = app.data.lock().await;
    data.editors.check(headers)?;
    Ok(data)
}

async fn upload(
    State(app): State<App>,
    headers: HeaderMap,
    axum::extract::Query(query): axum::extract::Query<Upload>,
    bytes: axum::body::Bytes,
) -> Reply {
    let item = Resource::identify(query.name, &bytes)
        .ok_or((StatusCode::BAD_REQUEST, "Проверьте имя и формат файла"))?;
    let s = editing(&app, &headers).await?;
    let mut library = Library::read(&s.db).map_err(|_| STORAGE)?;
    if library.revision != query.revision {
        return Err(STALE);
    }
    resources::store(&app.resources, &item.id, &bytes).map_err(|_| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            "Не удалось записать файл ресурса",
        )
    })?;
    if !library.resources.iter().any(|r| r.id == item.id) {
        library.resources.push(item);
        if !library.save(&s.db).map_err(|_| STORAGE)? {
            return Err(STALE);
        }
    }
    Ok(Json(json!(library)))
}

async fn editor_resource(
    State(app): State<App>,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Result<Response, Error> {
    resource(&app, &id).await
}

async fn resource(app: &App, id: &str) -> Result<Response, Error> {
    let mime = resources::mime(id).ok_or(MISSING)?;
    let bytes = tokio::fs::read(app.resources.join(id))
        .await
        .map_err(|_| MISSING)?;
    Ok((
        [
            (header::CONTENT_TYPE, mime),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (header::CACHE_CONTROL, "no-store"),
            (
                header::CONTENT_SECURITY_POLICY,
                "default-src 'none'; sandbox",
            ),
        ],
        bytes,
    )
        .into_response())
}

#[derive(Deserialize)]
struct Removal {
    revision: u64,
    id: String,
    replacement: Option<String>,
}

async fn remove_resource(
    State(app): State<App>,
    headers: HeaderMap,
    Json(change): Json<Removal>,
) -> Reply {
    let s = editing(&app, &headers).await?;
    let mut library = Library::read(&s.db).map_err(|_| STORAGE)?;
    if library.revision != change.revision {
        return Err(STALE);
    }
    if !library.remove_resource(&change.id, change.replacement.as_deref())
        || change
            .replacement
            .is_some_and(|key| !app.resources.join(key).is_file())
    {
        return Err((
            StatusCode::BAD_REQUEST,
            "Выберите доступную замену того же типа",
        ));
    }
    if !library.save(&s.db).map_err(|_| STORAGE)? {
        return Err(STALE);
    }
    let _ = resources::collect(&s.db, &app.resources);
    Ok(Json(json!(library)))
}

async fn save_library(
    State(app): State<App>,
    headers: HeaderMap,
    Json(mut value): Json<Library>,
) -> Reply {
    if !value.valid() {
        return Err((StatusCode::BAD_REQUEST, "Проверьте настройки виджета"));
    }
    let s = editing(&app, &headers).await?;
    if Library::read(&s.db).map_err(|_| STORAGE)?.resources != value.resources
        || !value.save(&s.db).map_err(|_| STORAGE)?
    {
        return Err(STALE);
    }
    Ok(Json(json!(value)))
}

async fn dismiss_migration(State(app): State<App>) -> Reply {
    let mut s = app.data.lock().await;
    s.db.execute("DELETE FROM kv WHERE name='migrationNotice'", [])
        .map_err(|_| STORAGE)?;
    s.migration_notice = false;
    Ok(Json(json!({})))
}

async fn publish(
    State(app): State<App>,
    headers: HeaderMap,
    Json(mut layout): Json<Layout>,
) -> Reply {
    if !layout.valid() || layout.version >= crate::live::FIRST_VERSION - 1 {
        return Err((StatusCode::BAD_REQUEST, "Некорректный макет"));
    }
    let mut s = editing(&app, &headers).await?;
    if s.layout.version != layout.version {
        return Err((StatusCode::CONFLICT, "Обновите страницу. Макет уже изменён"));
    }
    if s.upgrade_required() {
        return Err(UPGRADE);
    }
    layout.take_legacy_rotation();
    layout.version += 1;
    if layout
        .all_resources()
        .collect::<std::collections::HashSet<_>>()
        .iter()
        .any(|id| !app.resources.join(id).is_file())
    {
        return Err((
            StatusCode::BAD_REQUEST,
            "Ресурс недоступен. Загрузите файл повторно",
        ));
    }
    // JSON normalization (notably integer thresholds stored as f64) may grow
    // a request that fit the body limit beyond the panel's download limit.
    if serde_json::to_vec(&layout).map_err(|_| STORAGE)?.len() > MAX_LAYOUT_BYTES {
        return Err((
            StatusCode::PAYLOAD_TOO_LARGE,
            "Размер публикации превышает 1 МиБ",
        ));
    }
    profile::publish(&mut s.db, &layout).map_err(|_| STORAGE)?;
    let _ = resources::collect(&s.db, &app.resources);
    let old = std::mem::replace(&mut s.layout, layout);
    s.delivery.publish(old);
    s.live.publishing();
    if s.delivery.previous.is_none() {
        reset_readings(&app, &mut s);
    }
    app.version.send_replace(s.layout.version);
    let _ = app.wake.try_send(());
    Ok(Json(json!({"version":s.layout.version})))
}
#[derive(Deserialize)]
struct Retry {
    version: u64,
}

async fn retry_delivery(
    State(app): State<App>,
    headers: HeaderMap,
    Json(request): Json<Retry>,
) -> Reply {
    let mut s = editing(&app, &headers).await?;
    // An old APK cannot open WSS. Recheck compatibility without clearing
    // the publication guard or queuing work for another session.
    if s.upgrade_required() {
        return Err(UPGRADE);
    }
    if !s.connected || request.version != s.layout.version || s.delivery.error.is_none() {
        return Err(PANEL_UNAVAILABLE);
    }
    s.delivery.begin();
    s.live.publishing();
    app.version.send_replace(s.layout.version);
    Ok(Json(json!({})))
}

fn reset_readings(app: &App, s: &mut Data) {
    s.background_readings.clear();
    app.metrics.send_replace(None);
    app.controller.state.send_replace(None);
    s.viewport = None;
}

const PANEL_UNAVAILABLE: Error = (StatusCode::CONFLICT, "Панель телефона недоступна");

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OpenPage {
    session: u64,
    version: u64,
    orientation: Orientation,
    page_id: String,
}

impl OpenPage {
    fn check(&self, data: &Data, session: u64) -> Result<(), Error> {
        if self.session != session || !data.streaming() {
            return Err(PANEL_UNAVAILABLE);
        }
        if self.version != data.panel_layout().version {
            return Err((
                StatusCode::CONFLICT,
                "Версия опубликованного макета изменилась",
            ));
        }
        if data.screen.as_ref().map(|screen| screen.orientation) != Some(self.orientation) {
            return Err((
                StatusCode::CONFLICT,
                "Проверьте текущую ориентацию телефона",
            ));
        }
        let dashboard = match self.orientation {
            Orientation::Portrait => &data.panel_layout().dashboards.portrait,
            Orientation::Landscape => &data.panel_layout().dashboards.landscape,
        };
        if !dashboard.pages.iter().any(|page| page.id == self.page_id) {
            return Err((
                StatusCode::NOT_FOUND,
                "Страница отсутствует в опубликованном макете",
            ));
        }
        Ok(())
    }

    fn message(self) -> Message {
        Message::Text(
            json!({"type":"openPage","version":self.version,"orientation":self.orientation,"pageId":self.page_id})
                .to_string()
                .into(),
        )
    }
}

async fn open_page(State(app): State<App>, Json(command): Json<OpenPage>) -> Reply {
    let data = app.data.lock().await;
    command.check(&data, *app.session.borrow())?;
    data.page_commands
        .as_ref()
        .ok_or(PANEL_UNAVAILABLE)?
        .try_send(command)
        .map_err(|_| PANEL_UNAVAILABLE)?;
    Ok(Json(json!({})))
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
#[derive(Deserialize)]
struct Change {
    session: u64,
    action: String,
    enable: bool,
    #[serde(default)]
    restore: bool,
}
const OFFLINE: Error = (StatusCode::CONFLICT, "Подключите телефон и обновите APK.");
async fn behavior(State(app): State<App>, Json(change): Json<Change>) -> Reply {
    use crate::usb::power;
    if change.restore && change.enable {
        return Err(FORBIDDEN);
    }
    if change.action == "power" {
        let action = if change.restore { power::Action::Restore } else { power::Action::Set(change.enable) };
        power::update(&app, change.session, action)
            .await
            .map_err(|e| (StatusCode::CONFLICT, e))?;
        return Ok(Json(json!({})));
    }
    let mut s = app.data.lock().await;
    let mut next = s.behavior.clone();
    if !s.connected || *app.session.borrow() != change.session {
        return Err(OFFLINE);
    }
    let tx = next.commands.as_ref().ok_or(OFFLINE)?.clone();
    let permit = tx.try_reserve().map_err(|_| OFFLINE)?;
    let pref = match change.action.as_str() {
        "pin" => &mut next.pin,
        "home" => &mut next.home,
        _ => return Err(FORBIDDEN),
    };
    if !change.restore {
        *pref = change.enable;
    }
    next.review = false;
    next.error = None;
    next.save(&s.db).map_err(|_| STORAGE)?;
    s.behavior = next;
    permit
        .send(json!({"type":"behavior","action":change.action,"enable":change.enable}).to_string());
    Ok(Json(json!({})))
}

async fn revoke(State(app): State<App>) -> Reply {
    let mut s = app.data.lock().await;
    let mut detached = s.behavior.clone();
    detached.commands = None;
    detached.current = None;
    detached.error = None;
    detached.review = false;
    let tx = s.db.transaction().map_err(|_| STORAGE)?;
    detached.save(&tx).map_err(|_| STORAGE)?;
    tx.execute("DELETE FROM kv WHERE name='pair'", [])
        .map_err(|_| STORAGE)?;
    tx.commit().map_err(|_| STORAGE)?;
    s.behavior = detached;
    s.paired = None;
    s.panel_device = None;
    s.delivery = Default::default();
    s.pending = None;
    s.connected = false;
    s.live = Default::default();
    s.incompatible_panel = None;
    s.page_commands = None;
    s.viewport = None;
    s.screen = None;
    let _ = app.wake.try_send(());
    app.session.send_modify(|n| *n += 1);
    Ok(Json(json!({})))
}
const PROTOCOL_HEADER: &str = "x-phoneboard-protocol";
const LEGACY_PROTOCOL_HEADER: &str = "x-phonebox-protocol";

const PANEL_PROTOCOL: u8 = 10;
const UPGRADE: Error = (
    StatusCode::UPGRADE_REQUIRED,
    "Обновите APK Phone Board до версии 0.9",
);

fn check_panel(s: &mut Data, hash: &str, headers: &HeaderMap) -> Result<(), Error> {
    if s.paired.as_deref() != Some(hash) {
        return Err(FORBIDDEN);
    }
    if headers
        .get(PROTOCOL_HEADER)
        .or_else(|| headers.get(LEGACY_PROTOCOL_HEADER))
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u8>().ok())
        != Some(PANEL_PROTOCOL)
    {
        if !s.connected {
            s.incompatible_panel = Some(Instant::now());
        }
        return Err(UPGRADE);
    }
    s.incompatible_panel = None;
    Ok(())
}

async fn panel_resource(
    State(app): State<App>,
    method: axum::http::Method,
    headers: HeaderMap,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Result<Response, Error> {
    let hash = phone_hash(&headers)?;
    {
        let mut s = app.data.lock().await;
        check_panel(&mut s, &hash, &headers)?;
        if !s.layout.visible_resources().any(|key| key == id)
            && !s
                .live
                .target
                .as_ref()
                .is_some_and(|l| l.visible_resources().any(|key| key == id))
        {
            return Err(MISSING);
        }
    }
    if method == axum::http::Method::HEAD {
        resources::mime(&id).ok_or(MISSING)?;
        let file = tokio::fs::metadata(app.resources.join(&id))
            .await
            .map_err(|_| MISSING)?;
        if !file.is_file() {
            return Err(MISSING);
        }
        return Ok([(header::CONTENT_LENGTH, file.len().to_string())].into_response());
    }
    resource(&app, &id).await
}

async fn live_layout(
    State(app): State<App>,
    headers: HeaderMap,
    axum::extract::Path(version): axum::extract::Path<u64>,
) -> Result<impl IntoResponse, Error> {
    panel_snapshot(app, headers, Some(version)).await
}

async fn layout(State(app): State<App>, headers: HeaderMap) -> Result<impl IntoResponse, Error> {
    panel_snapshot(app, headers, None).await
}

async fn panel_snapshot(
    app: App,
    headers: HeaderMap,
    preview: Option<u64>,
) -> Result<impl IntoResponse, Error> {
    let hash = phone_hash(&headers)?;
    let mut s = app.data.lock().await;
    check_panel(&mut s, &hash, &headers)?;
    let snapshot = match preview {
        Some(version) => s
            .live
            .target
            .as_ref()
            .filter(|l| l.version == version)
            .ok_or(MISSING)?,
        None => &s.layout,
    };
    Ok((
        [
            ("cache-control", "no-store".to_string()),
            (PROTOCOL_HEADER, PANEL_PROTOCOL.to_string()),
            ("x-phoneboard-controls", "1".to_string()),
            (LEGACY_PROTOCOL_HEADER, PANEL_PROTOCOL.to_string()),
        ],
        Json(json!(snapshot)),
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
    let mut s = app.data.lock().await;
    check_panel(&mut s, &hash, &headers)?;
    drop(s);
    let supports_live = headers.get("x-phoneboard-live").is_some_and(|v| v == "1");
    Ok(ws
        .max_message_size(4096)
        .max_frame_size(4096)
        .on_upgrade(move |socket| stream(app.clone(), hash, socket, supports_live)))
}
fn reading(m: Option<Metrics>, version: Option<u64>) -> Option<Message> {
    m.map(|metrics| {
        Message::Text(
            json!({"type":"metrics","version":version,"metrics":metrics})
                .to_string()
                .into(),
        )
    })
}
fn layout_digest(layout: &Layout) -> String {
    // Hash the exact JSON returned by /layout, including both dashboards.
    hex::encode(Sha256::digest(json!(layout).to_string()))
}

fn present(version: u64) -> Message {
    Message::Text(
        json!({"type":"present","version":version})
            .to_string()
            .into(),
    )
}

fn resume_panel(s: &mut Data, version: u64, digest: &str) -> Option<Message> {
    if s.delivery.applied.is_some_and(|last| version < last) || version > s.layout.version {
        return None;
    }
    if version == s.layout.version {
        if layout_digest(&s.layout) != digest {
            return None;
        }
        s.delivery.applied(version);
        s.delivery.saved(version);
    } else {
        // Never grant permissions from a phone-supplied layout. Only restore an
        // exact match from our history, leaving the newer delivery pending.
        let previous = profile::snapshot(&s.db, version).ok()??;
        if previous.version != version || layout_digest(&previous) != digest {
            return None;
        }
        s.delivery.previous = Some(previous);
        s.delivery.applied = Some(version);
        s.delivery.saved = s.delivery.saved.max(Some(version));
    }
    Some(present(version))
}

async fn revision(app: &App, version: &mut tokio::sync::watch::Receiver<u64>) -> Message {
    let s = app.data.lock().await;
    version.borrow_and_update();
    if let Some(target) = &s.live.target {
        return Message::Text(
            json!({"type":"layout","version":target.version,"sha256":layout_digest(target),
            "live":true,"page":s.live.page,"selection":s.live.selection})
            .to_string()
            .into(),
        );
    }
    let publication = if s.live.returning {
        s.working_layout()
    } else {
        &s.layout
    };
    let mut event =
        json!({"type":"layout","version":publication.version,"sha256":layout_digest(publication)});
    if s.live.returning {
        event["returning"] = true.into();
    }
    Message::Text(event.to_string().into())
}
fn ack(id: u64, ok: bool) -> Message {
    Message::Text(json!({"type":"ack","id":id,"ok":ok}).to_string().into())
}

async fn stream(app: App, hash: String, mut socket: WebSocket, supports_live: bool) {
    // Subscribe before waking the sampler: static sources only emit once.
    let mut metrics = app.metrics.subscribe();
    // Only this stream receives its commands. Reconnect starts with an empty channel.
    let (commands, mut requests) = tokio::sync::mpsc::channel::<String>(1);
    let (page_commands, mut page_requests) = tokio::sync::mpsc::channel(1);
    let (mut generation, id, mut settings) = {
        let mut s = app.data.lock().await;
        if s.paired.as_ref() != Some(&hash) {
            return;
        }
        app.session.send_modify(|n| *n += 1);
        s.behavior.commands = None;
        s.connected = true;
        s.panel_device = None;
        s.live = Default::default();
        s.live.supported = supports_live;
        s.delivery.new_session();
        s.incompatible_panel = None;
        s.page_commands = Some(page_commands);
        s.viewport = None;
        s.screen = None;
        let _ = app.wake.try_send(());
        s.panel_settings.applied = false;
        s.panel_settings.error = None;
        (
            app.session.subscribe(),
            *app.session.borrow(),
            s.settings_changed.subscribe(),
        )
    };
    if app.usb.is_some() {
        tokio::spawn(crate::usb::identify_panel(app.clone(), id));
    }
    settings.mark_changed();
    let mut pending_settings = None;
    let mut version = app.version.subscribe();
    let mut media = app.controller.state.subscribe();
    media.mark_changed();
    let mut first_report = true;
    let mut visible_version = None;
    let mut discord_visible = false;
    let mut discord_last = None;
    let mut discord_tick = tokio::time::interval(Duration::from_millis(150));
    discord_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let (reply, mut acks) = tokio::sync::mpsc::channel(8);
    let mut previous = 0;
    let mut command_time = None;
    let mut ping = tokio::time::interval(Duration::from_secs(8));
    let mut lock_check = tokio::time::interval(Duration::from_millis(500));
    let mut pong = Instant::now();
    let mut msg = Some(revision(&app, &mut version).await);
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
            _=settings.changed()=>{
                let s=app.data.lock().await;
                settings.borrow_and_update();
                let revision=s.panel_settings.revision;
                pending_settings=Some((revision,Instant::now()));
                Some(Message::Text(json!({"type":"panelSettings","behavior":true,"revision":revision,
                    "values":s.panel_settings.values}).to_string().into()))
            },
            _=lock_check.tick()=>{
                let mut s=app.data.lock().await;
                if *generation.borrow()!=id {break}
                if let Some((revision,sent))=pending_settings {
                    if revision==s.panel_settings.revision && sent.elapsed()>Duration::from_secs(10) && s.panel_settings.error.is_none() {
                        s.panel_settings.error=Some("Телефон не подтвердил настройки. Проверьте версию APK.".into());
                    }
                }
                if s.live.run.is_some() && !crate::desktop::unlocked() {
                    let version=s.layout.version;
                    s.live.finish(&app,version);
                }
                None
            },
            _=version.changed()=>{
                Some(revision(&app, &mut version).await)
            },
            Some(command)=requests.recv()=>Some(Message::Text(command.into())),
            Some(command)=page_requests.recv()=>{
                let data=app.data.lock().await;
                command.check(&data, *generation.borrow()).ok().map(|()| command.message())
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
            _=media.changed(), if visible_version.is_some()=>{
                let data=app.data.lock().await;
                crate::controller::frame(&data,media.borrow_and_update().as_ref(),visible_version)
                    .map(|text|Message::Text(text.into()))
            },
            _=metrics.changed(), if visible_version.is_some()=>reading(metrics.borrow_and_update().clone(),visible_version),
            _=ping.tick()=>{
                if pong.elapsed()>Duration::from_secs(25){break}
                Some(Message::Ping(Default::default()))
            },
            r=socket.recv()=>match r{
                Some(Ok(Message::Pong(_)))=>{pong=Instant::now();None},
                Some(Ok(Message::Ping(_)))=>None,
                Some(Ok(Message::Text(text))) if text.len()<=MAX_VISIBILITY_BYTES=>{
                    let input = serde_json::from_str::<Input>(&text);
                    if text.len() > MAX_REQUEST_BYTES && !matches!(input, Ok(Input::Visibility{..})) {
                        break;
                    }
                    match input {
                        Ok(Input::PanelSettingsResult{revision,error})=>{
                            let mut s=app.data.lock().await;
                            if *generation.borrow()!=id {break}
                            if revision==s.panel_settings.revision && pending_settings.is_some_and(|(r,_)|r==revision) {
                                pending_settings=None;
                                s.panel_settings.applied=error.is_none();
                                s.panel_settings.error=error;
                            }
                            None
                        }
                        Ok(Input::Behavior{device,model,pinned,home,error})=>{
                            let mut s=app.data.lock().await;
                            if *generation.borrow()!=id || device.len()!=32 || !device.bytes().all(|b|b.is_ascii_hexdigit()) {break}
                            let mut next=s.behavior.clone();
                            if next.current.as_ref()!=Some(&device) {
                                if next.commands.is_some() {break}
                                next.review |= !next.devices.is_empty();
                                next.current=Some(device.clone());
                            }
                            let actual=next.devices.entry(device).or_default();
                            actual.model=model;
                            if next.commands.is_none() {
                                actual.power=None;
                                if s.panel_device.is_some() {
                                    let app=app.clone();
                                    tokio::spawn(async move {
                                        use crate::usb::power;
                                        let _ = power::update(&app,id,power::Action::Inspect).await;
                                    });
                                }
                            }
                            actual.pinned=pinned;
                            actual.home=home;
                            next.error=error;
                            next.commands=Some(commands.clone());
                            if next.save(&s.db).is_err() {break}
                            s.behavior=next;
                            None
                        }
                        Ok(Input::Screen{screen})=>{
                            if screen.valid() {
                                let mut s=app.data.lock().await;
                                if *generation.borrow()!=id {break}
                                s.screen=Some(screen);
                            }
                            None
                        }
                        Ok(Input::Progress(p))=>{
                            let mut s=app.data.lock().await;
                            if *generation.borrow()!=id {break}
                            if p.version==s.layout.version { s.delivery.progress(p); }
                            None
                        }
                        Ok(Input::Failed{version,reason,retry})=>{
                            let mut s=app.data.lock().await;
                            if *generation.borrow()!=id {break}
                            // A broken working copy must not leave a draft on the screen after exit.
                            if s.live.returning && version==s.working_layout().version { break; }
                            if version==s.layout.version {
                                s.delivery.fail(reason,retry);
                                if s.delivery.error.is_some() && s.delivery.retry==0 {
                                    s.live.applying=false;
                                }
                            }
                            else if s.live.accepts(version) { s.live.failed = retry == 0; }
                            None
                        }
                        Ok(Input::Resume{version:v,sha256})=>{
                            let mut s=app.data.lock().await;
                            if *generation.borrow()!=id {break}
                            if first_report {
                                first_report=false;
                                let restored=resume_panel(&mut s,v,&sha256);
                                if restored.is_some() { reset_readings(&app,&mut s); }
                                restored
                            } else {None}
                        }
                        Ok(Input::EndPreview{version})=>{
                            let mut s=app.data.lock().await;
                            if *generation.borrow()!=id {break}
                            if s.live.shown.as_ref().is_some_and(|l| l.version==version) {
                                let publication=s.layout.version;
                                s.live.finish(&app,publication);
                            }
                            None
                        }
                        Ok(Input::Saved{version:v})=>{
                            let mut s=app.data.lock().await;
                            if *generation.borrow()!=id {break}
                            if s.live.returning && v==s.working_layout().version {
                                s.live.restored=Some(v);
                                Some(present(v))
                            } else if s.live.prepare(v) {
                                Some(present(v))
                            } else if v==s.layout.version && !s.delivery.ready {
                                s.delivery.saved(v);
                                first_report=false;
                                Some(present(v))
                            } else {None}
                        }
                        Ok(Input::Visibility{version:shown,visible,cards,committed})=>{
                            let mut s=app.data.lock().await;
                            if *generation.borrow()!=id {break}
                            let count=cards.len();
                            let ids=cards.into_iter().collect::<std::collections::BTreeSet<_>>();
                            let switching=visible && committed;
                            let restored=switching && s.live.restored==Some(shown) && shown==s.working_layout().version;
                            let current=s.delivery.ready && s.layout.version==shown &&
                                (s.live.shown.is_none() || switching && s.live.applying);
                            let crossing=switching && s.delivery.in_flight(shown).is_some();
                            let layout=if restored {Some(s.working_layout())}
                                else if current {Some(&s.layout)}
                                else if crossing {s.delivery.in_flight(shown)}
                                else if shown>=crate::live::FIRST_VERSION {s.live.candidate(shown,switching)}
                                else {s.delivery.previous.as_ref().filter(|_|s.live.shown.is_none())};
                            if count==ids.len() && count<=MAX_VISIBLE_CARDS && layout.is_some_and(|layout|
                                layout.version==shown &&
                                ids.iter().all(|key|layout.all_cards().any(|c|c.id==*key && !c.is_navigation()))) {
                                if restored {
                                    s.live.reset();
                                    reset_readings(&app,&mut s);
                                    if !s.delivery.confirmed && (s.delivery.error.is_none() || s.delivery.retry>0) {
                                        s.delivery.begin();
                                        app.version.send_replace(s.layout.version);
                                    }
                                } else if s.live.commit(shown) {
                                    reset_readings(&app,&mut s);
                                } else if crossing {
                                    s.live.reset();
                                    s.delivery.commit_in_flight();
                                    reset_readings(&app,&mut s);
                                } else if current && visible && !s.delivery.confirmed {
                                    s.live.reset();
                                    s.delivery.applied(shown);
                                    reset_readings(&app,&mut s);
                                }
                                let last=s.viewport.take().unwrap_or_default();
                                s.viewport=Some(crate::schedule::Viewport{visible,cards:if visible{ids}else{last.cards}});
                                visible_version=visible.then_some(shown);
                                discord_visible=crate::discord_panel::visible(&s);
                                discord_last=None;
                                if visible {media.mark_changed();}
                                let _=app.wake.try_send(());
                            }
                            None
                        }
                        Ok(Input::Discord{id:serial,version,card,button,revision,action,target,value})=>{
                            let fresh=serial>previous && serial<=9_007_199_254_740_991;
                            if fresh {previous=serial;}
                            let cmd=crate::discord_panel::PanelCommand{session:id,version,card,button,revision,action,target,value};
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
                        Ok(input @ Input::Command{id:serial,version,..})=>{
                            let now=Instant::now();
                            let fresh=serial>previous && serial<=9_007_199_254_740_991;
                            if fresh {previous=serial;}
                            let permit=fresh && visible_version==Some(version) && command_time.is_none_or(|t:Instant|t.elapsed()>=Duration::from_millis(30));
                            match &input {
                              Input::Command{action,target,card:Some(card),button:Some(button),value:None,..} if action=="lockComputer" => {
                                // Never wait behind storage or another command while the socket may close.
                                let accepted = permit && target=="windows" && app.data.try_lock().is_ok_and(|data| {
                                    *app.session.borrow()==id && data.paired.as_ref()==Some(&hash)
                                        && data.allows_lock(version,card,button)
                                        && (app.test_dir.is_some() || (!app.headless && crate::desktop::lock()))
                                });
                                if accepted {command_time=Some(now);}
                                Some(ack(serial,accepted))
                              }
                              _ => {
                                let request=MediaRequest{session:id,received:now,input,reply:reply.clone()};
                                if permit && app.controller.commands.try_send(request).is_ok(){
                                    command_time=Some(now);
                                    None
                                } else {Some(ack(serial,false))}
                              }
                            }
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
        s.behavior.commands = None;
        s.connected = false;
        s.live = Default::default();
        s.delivery.new_session();
        s.incompatible_panel = None;
        s.page_commands = None;
        s.viewport = None;
        s.screen = None;
        let _ = app.wake.try_send(());
    }
}
