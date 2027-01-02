#![cfg_attr(all(not(test), not(debug_assertions)), windows_subsystem = "windows")]

mod api;
mod behavior;
mod catalog;
mod controller;
mod delivery;
mod desktop;
mod discord;
mod discord_panel;
mod draft;
mod gpu;
mod history;
mod io_metrics;
mod live;
mod media;
mod monitor;
mod panel_screen;
mod panel_settings;
mod profile;
mod schedule;
mod sensors;
mod startup;
mod usb;

use anyhow::{Context, Result};
use monitor::Metrics;
use profile::{Layout, Profile};
use std::{
    net::{Ipv4Addr, TcpListener},
    path::PathBuf,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::sync::{watch, Mutex};

type App = Arc<Agent>;
struct Agent {
    stop_usb: watch::Sender<bool>,
    erased: watch::Sender<bool>,
    headless: bool,
    test_dir: Option<PathBuf>,
    usb: Option<usb::Service>,
    wake: std::sync::mpsc::SyncSender<()>,
    controller: controller::Controller,
    data: Mutex<Data>,
    metrics: watch::Sender<Option<Metrics>>,
    version: watch::Sender<u64>,
    session: watch::Sender<u64>,
    host: String,
    admin: String,
    resources: PathBuf,
    cert: Vec<u8>,
}
struct Data {
    editors: draft::Editors,
    discord: discord::Integration,
    viewport: Option<schedule::Viewport>,
    screen: Option<panel_screen::PanelScreen>,
    db: rusqlite::Connection,
    layout: Layout,
    delivery: delivery::Delivery,
    live: live::Preview,
    paired: Option<String>,
    pending: Option<api::Pending>,
    usb: usb::Status,
    panel_device: Option<usb::Device>,
    settings_changed: watch::Sender<()>,
    behavior: behavior::Behavior,
    panel_settings: panel_settings::PanelSettings,
    editor_settings: panel_settings::EditorSettings,
    usb_settings: usb::Settings,
    windows: startup::Settings,
    connected: bool,
    incompatible_panel: Option<Instant>,
    migration_notice: bool,
    background_readings: monitor::Values,
    page_commands: Option<tokio::sync::mpsc::Sender<api::OpenPage>>,
    last_editor: Option<Instant>,
    media_preview: Option<Instant>,
}
impl Data {
    fn working_layout(&self) -> &Layout {
        self.delivery.previous.as_ref().unwrap_or(&self.layout)
    }

    fn panel_layout(&self) -> &Layout {
        self.live
            .shown
            .as_ref()
            .unwrap_or_else(|| self.working_layout())
    }

    // APK 0.6 retries /layout with exponential backoff up to eight seconds.
    // No WSS session exists after HTTP 426 to signal a disconnect.
    fn upgrade_required(&self) -> bool {
        self.incompatible_panel
            .is_some_and(|seen| seen.elapsed() < Duration::from_secs(12))
    }

    fn allows_lock(&self, version: u64, card: &str, button: &str) -> bool {
        let layout = self.panel_layout();
        self.controls_allowed()
            && layout.version == version
            && self
                .viewport
                .as_ref()
                .is_some_and(|v| v.cards.contains(card))
            && layout
                .all_cards()
                .find(|c| c.id == card)
                .and_then(|c| c.widget.as_ref()?.button(button))
                .is_some_and(|layer| layer.action.as_deref() == Some("lockComputer"))
    }

    fn controls_allowed(&self) -> bool {
        self.streaming()
            && (self.live.shown.is_none() || (!self.live.returning && desktop::unlocked()))
    }

    fn streaming(&self) -> bool {
        self.connected && self.viewport.as_ref().is_some_and(|v| v.visible)
    }
    fn active(&self) -> bool {
        self.connected
            || self
                .last_editor
                .is_some_and(|t| t.elapsed() < Duration::from_secs(4))
    }
}
fn random() -> Result<String> {
    let mut buf = [0; 32];
    getrandom::fill(&mut buf).map_err(|e| anyhow::anyhow!("{e}"))?;
    Ok(hex::encode(buf))
}
fn profile_dir(root: &std::path::Path) -> Result<PathBuf> {
    let dir = root.join("PhoneBoard");
    let previous = root.join("PhoneBox");
    if !dir.try_exists()? && previous.join("profile.db").try_exists()? {
        std::fs::rename(previous, &dir).context("Не удалось перенести профиль в PhoneBoard")?;
    }
    Ok(dir)
}

fn local_profile() -> Result<PathBuf> {
    let root = std::env::var_os("LOCALAPPDATA").context("LOCALAPPDATA не задан")?;
    profile_dir(std::path::Path::new(&root))
}

async fn run(headless: bool) -> Result<()> {
    let manual = std::env::args().any(|s| s == "--no-adb");
    let test_profile = if headless {
        std::env::var_os("PHONEBOARD_TEST_PROFILE")
            .or_else(|| std::env::var_os("PHONEBOX_TEST_PROFILE"))
    } else {
        None
    };
    let testing = manual && test_profile.is_some();
    let autostart = std::env::args().any(|arg| arg == "--autostart");
    let instance = if headless {
        None
    } else {
        match desktop::instance(!autostart)? {
            Some(event) => Some(event),
            None => return Ok(()),
        }
    };
    let phone = TcpListener::bind((Ipv4Addr::LOCALHOST, if testing { 0 } else { 43821 }))
        .context("Порт 43821 занят. Если Phone Board запущен, откройте редактор из трея.")?;
    let port = phone.local_addr()?.port();
    phone.set_nonblocking(true)?;
    let editor = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
    let host = editor.local_addr()?.to_string();
    let dir = match test_profile {
        Some(path) => PathBuf::from(path),
        None => local_profile()?,
    };
    let p = Profile::open(&dir)?;
    let windows = startup::Settings::load(&p.db)?;
    let test_dir = testing.then(|| dir.clone());
    if (!headless || testing)
        && !autostart
        && windows.autostart
        && startup::shortcut(test_dir.as_deref(), true).is_err()
    {
        if headless {
            anyhow::bail!("Cannot repair test shortcut");
        }
        desktop::error("Не удалось обновить Phone Board.lnk. Проверьте папку автозагрузки.");
    }
    let tls = axum_server::tls_rustls::RustlsConfig::from_der(vec![p.cert.clone()], p.key).await?;
    let (controller, requests) = controller::Controller::new();
    let (discord, changes) = discord::Integration::new(&p.db);
    let (wake, alarms) = std::sync::mpsc::sync_channel(1);
    let app = Arc::new(Agent {
        stop_usb: watch::channel(false).0,
        erased: watch::channel(false).0,
        headless,
        test_dir,
        usb: (!manual).then(|| usb::Service::new(dir.clone())),
        wake,
        controller,
        host,
        admin: random()?,
        resources: dir.join("resources"),
        cert: p.cert,
        metrics: watch::channel(None).0,
        version: watch::channel(p.layout.version).0,
        session: watch::channel(0).0,
        data: Mutex::new(Data {
            editors: draft::Editors::default(),
            discord,
            viewport: None,
            screen: None,
            windows,
            settings_changed: watch::channel(()).0,
            behavior: behavior::Behavior::load(&p.db)?,
            panel_settings: panel_settings::PanelSettings::load(&p.db)?,
            editor_settings: panel_settings::EditorSettings::load(&p.db)?,
            usb_settings: usb::Settings::load(&p.db)?,
            db: p.db,
            layout: p.layout,
            delivery: Default::default(),
            live: Default::default(),
            paired: p.paired,
            pending: None,
            connected: false,
            incompatible_panel: None,
            migration_notice: p.migration_notice,
            background_readings: Default::default(),
            page_commands: None,
            last_editor: None,
            media_preview: None,
            panel_device: None,
            usb: usb::Status::new(if manual {
                "ADB отключён"
            } else {
                "Поиск USB"
            }),
        }),
    });
    let url = format!("http://{}/#{}", app.host, app.admin);
    let (stop, mut quit) = watch::channel(false);
    let discord_worker = tokio::spawn(discord::run(app.clone(), changes, quit.clone()));
    // A disposable integration-test process follows its parent's pipe. This
    // also releases temporary profiles if the test runner exits unexpectedly.
    if testing && std::env::args().any(|s| s == "--exit-on-eof") {
        let stop = stop.clone();
        std::thread::Builder::new()
            .name("test-lifetime".into())
            .spawn(move || {
                let _ = std::io::copy(&mut std::io::stdin(), &mut std::io::sink());
                stop.send_replace(true);
            })?;
    }
    let mobile = axum_server::from_tcp_rustls(phone, tls)?
        .serve(api::phone(app.clone()).into_make_service());
    let mut erased = app.erased.subscribe();
    let local = axum::serve(editor, api::editor(app.clone())).with_graceful_shutdown(async move {
        let _ = erased.changed().await;
    });
    let monitoring = {
        let app = app.clone();
        let stop = quit.clone();
        std::thread::Builder::new()
            .name("telemetry".into())
            .spawn(move || schedule::run(app, stop, alarms))?
    };
    let media_worker = {
        let app = app.clone();
        let stop = quit.clone();
        std::thread::Builder::new()
            .name("media".into())
            .spawn(move || controller::run(app, requests, stop))?
    };
    let usb = if !manual {
        Some(tokio::spawn(usb::run(app.clone(), app.stop_usb.subscribe())))
    } else {
        None
    };
    if headless {
        if testing {
            println!("http://{}/?testPort={port}#{}", app.host, app.admin)
        } else {
            println!("{url}")
        }
    } else {
        let stop = stop.clone();
        let runtime = (!manual).then(|| (tokio::runtime::Handle::current(), Arc::downgrade(&app)));
        std::thread::spawn(move || {
            desktop::tray(
                url,
                stop,
                runtime,
                instance.unwrap(),
                !autostart || windows.open_editor,
            )
        });
    }
    tokio::select! {
        r=mobile=>r?,
        r=local=>r?,
        _=quit.changed()=>{},
        _=tokio::signal::ctrl_c()=>{}
    }
    stop.send_replace(true);
    app.stop_usb.send_replace(true);
    let _ = discord_worker.await;
    let _ = app.wake.try_send(());
    app.session.send_modify(|n| *n += 1);
    let _ = media_worker.join();
    let _ = monitoring.join();
    if let Some(job) = usb {
        let _ = tokio::time::timeout(Duration::from_secs(6), job).await;
    }
    Ok(())
}

#[test]
fn migrates_previous_profile_only_once() -> Result<()> {
    let root = std::env::temp_dir().join(format!("phoneboard-profile-{}", random()?));
    let old = root.join("PhoneBox");
    let new = root.join("PhoneBoard");
    assert_eq!(profile_dir(&root)?, new);
    std::fs::create_dir_all(&old)?;
    std::fs::write(old.join("profile.db"), b"existing")?;
    assert_eq!(profile_dir(&root)?, new);
    assert!(!old.exists());
    std::fs::create_dir(&old)?;
    std::fs::write(old.join("profile.db"), b"other")?;
    assert_eq!(profile_dir(&root)?, new);
    assert_eq!(std::fs::read(new.join("profile.db"))?, b"existing");
    assert_eq!(std::fs::read(old.join("profile.db"))?, b"other");
    std::fs::remove_dir_all(root)?;
    Ok(())
}
#[tokio::main]
async fn main() {
    let headless = std::env::args().any(|s| s == "--headless");
    if let Err(e) = run(headless).await {
        if headless {
            eprintln!("{e:#}")
        } else {
            desktop::error(&format!("{e:#}"))
        }
        std::process::exit(1);
    }
}
