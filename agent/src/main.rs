#![cfg_attr(all(not(test), not(debug_assertions)), windows_subsystem = "windows")]

mod api;
mod catalog;
mod desktop;
mod gpu;
mod io_metrics;
mod monitor;
mod profile;
mod sensors;
mod usb;

use anyhow::{Context, Result};
use monitor::{Metrics, Sampler};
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
    data: Mutex<Data>,
    metrics: watch::Sender<Option<Metrics>>,
    version: watch::Sender<u64>,
    session: watch::Sender<u64>,
    host: String,
    admin: String,
    cert: Vec<u8>,
}
struct Data {
    db: rusqlite::Connection,
    layout: Layout,
    paired: Option<String>,
    pending: Option<api::Pending>,
    adb: String,
    connected: bool,
    panel_protocol: Option<u8>,
    last_editor: Option<Instant>,
}
fn random() -> Result<String> {
    let mut buf = [0; 32];
    getrandom::fill(&mut buf).map_err(|e| anyhow::anyhow!("{e}"))?;
    Ok(hex::encode(buf))
}
fn monitor(app: App, quit: watch::Receiver<bool>) {
    // Windows provider handles stay on this one thread. Do not hold the
    // application mutex while calling the driver or enumerating processes.
    let mut sampler = Sampler::default();
    let mut active = false;
    while !*quit.borrow() {
        let start = Instant::now();
        let selection = {
            let data = app.data.blocking_lock();
            (data.connected
                || data
                    .last_editor
                    .is_some_and(|t| t.elapsed() < Duration::from_secs(4)))
            .then(|| (data.layout.version, data.layout.selected()))
        };
        if let Some((version, wanted)) = selection {
            active = true;
            let result = sampler.measure(&wanted);
            if app.data.blocking_lock().layout.version == version {
                app.metrics.send_replace(result);
            }
        } else if active {
            sampler = Sampler::default();
            app.metrics.send_replace(None);
            active = false;
        }
        std::thread::sleep(
            Duration::from_secs(1)
                .saturating_sub(start.elapsed())
                .max(Duration::from_millis(50)),
        );
    }
}
async fn run(headless: bool) -> Result<()> {
    let manual = std::env::args().any(|s| s == "--no-adb");
    let dir = if headless {
        std::env::var_os("PHONEBOX_TEST_PROFILE").map(PathBuf::from)
    } else {
        None
    }
    .unwrap_or(
        PathBuf::from(std::env::var_os("LOCALAPPDATA").context("LOCALAPPDATA не задан")?)
            .join("PhoneBox"),
    );
    let testing = headless && manual && std::env::var_os("PHONEBOX_TEST_PROFILE").is_some();
    let phone = TcpListener::bind((Ipv4Addr::LOCALHOST, if testing { 0 } else { 43821 }))
        .context("Порт 43821 занят. Если Phone Box запущен, откройте редактор из трея.")?;
    let port = phone.local_addr()?.port();
    phone.set_nonblocking(true)?;
    let editor = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
    let host = editor.local_addr()?.to_string();
    let p = Profile::open(&dir)?;
    let tls = axum_server::tls_rustls::RustlsConfig::from_der(vec![p.cert.clone()], p.key).await?;
    let app = Arc::new(Agent {
        host,
        admin: random()?,
        cert: p.cert,
        metrics: watch::channel(None).0,
        version: watch::channel(p.layout.version).0,
        session: watch::channel(0).0,
        data: Mutex::new(Data {
            db: p.db,
            layout: p.layout,
            paired: p.paired,
            pending: None,
            connected: false,
            panel_protocol: None,
            last_editor: None,
            adb: if manual {
                "ADB отключён"
            } else {
                "Поиск USB"
            }
            .into(),
        }),
    });
    let url = format!("http://{}/#{}", app.host, app.admin);
    let (stop, mut quit) = watch::channel(false);
    let mobile = axum_server::from_tcp_rustls(phone, tls)?
        .serve(api::phone(app.clone()).into_make_service());
    let local = axum::serve(editor, api::editor(app.clone()));
    let monitoring = {
        let app = app.clone();
        let stop = quit.clone();
        std::thread::Builder::new()
            .name("telemetry".into())
            .spawn(move || monitor(app, stop))?
    };
    let usb = if !manual {
        Some(tokio::spawn(usb::run(app.clone(), quit.clone())))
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
        let runtime = (!manual).then(tokio::runtime::Handle::current);
        std::thread::spawn(move || desktop::tray(url, stop, runtime));
    }
    tokio::select! {
        r=mobile=>r?,
        r=local=>r?,
        _=quit.changed()=>{},
        _=tokio::signal::ctrl_c()=>{}
    }
    stop.send_replace(true);
    let _ = monitoring.join();
    if let Some(job) = usb {
        let _ = tokio::time::timeout(Duration::from_secs(6), job).await;
    }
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
