use crate::App;
#[cfg(test)]
mod tests;
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use std::{path::PathBuf, process::Stdio, time::Duration};
use tokio::{
    process::Command,
    sync::watch,
    time::{sleep, timeout},
};
const PORT: &str = "tcp:43821";
pub const TOOLS_LIST: &str = ".phoneboard-files.json";

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Settings {
    pub auto_open: bool,
    pub wake: bool,
}

impl Settings {
    pub fn load(db: &rusqlite::Connection) -> anyhow::Result<Self> {
        let raw: Option<String> = db
            .query_row("SELECT data FROM kv WHERE name='usb'", [], |row| row.get(0))
            .optional()?;
        Ok(raw
            .map(|value| serde_json::from_str(&value))
            .transpose()?
            .unwrap_or(Self {
                auto_open: true,
                wake: false,
            }))
    }

    pub fn save(self, db: &rusqlite::Connection) -> anyhow::Result<()> {
        db.execute(
            "INSERT OR REPLACE INTO kv VALUES ('usb', ?1)",
            [serde_json::to_string(&self)?],
        )?;
        Ok(())
    }
}
mod apk;
pub mod power;
mod tools;
pub(crate) use tools::checksum as tool_checksum;

pub struct Service {
    dir: PathBuf,
    refresh: tokio::sync::Notify,
    busy: tokio::sync::Mutex<()>,
    screen: tokio::sync::Mutex<()>,
}

impl Service {
    pub fn try_lock_idle(&self) -> Result<tokio::sync::MutexGuard<'_, ()>, &'static str> {
        self.busy.try_lock().map_err(|_| "Дождитесь окончания операции USB.")
    }

    pub fn new(dir: PathBuf) -> Self {
        Self {
            dir,
            refresh: Default::default(),
            busy: Default::default(),
            screen: Default::default(),
        }
    }

    pub async fn prepare(&self, app: &App) -> Result<(), &'static str> {
        let _guard = self
            .busy
            .try_lock()
            .map_err(|_| "Подготовка уже выполняется.")?;
        if !app.data.lock().await.usb.missing {
            return Err("Повторно проверьте состояние ADB.");
        }
        if tools::find(&self.dir).await.is_none() {
            tools::download(&self.dir).await?;
        }
        self.refresh.notify_one();
        Ok(())
    }
}
trait Adb {
    async fn exec(&self, args: &[&str]) -> Result<String, String>;
}

impl Adb for PathBuf {
    async fn exec(&self, args: &[&str]) -> Result<String, String> {
        let mut command = Command::new(self);
        command
            .args(args)
            .env_remove("ANDROID_SERIAL")
            .kill_on_drop(true)
            .stdin(Stdio::null())
            .creation_flags(0x08000000);
        let seconds = if args.get(2) == Some(&"install") {
            120
        } else {
            5
        };
        let output = timeout(Duration::from_secs(seconds), command.output())
            .await
            .map_err(|_| "ADB не ответил вовремя")?
            .map_err(|_| "Не удалось запустить ADB")?;
        let stdout = String::from_utf8_lossy(&output.stdout);
        let stderr = String::from_utf8_lossy(&output.stderr);
        if output.status.success() && !stderr.contains("Error") {
            Ok(stdout.trim().into())
        } else {
            Err(format!("{stdout}\n{stderr}"))
        }
    }
}
fn reverse_target(list: &str) -> Option<&str> {
    list.lines().find_map(|line| {
        let mut words = line.split_whitespace().rev();
        let dest = words.next()?;
        (words.next()? == PORT).then_some(dest)
    })
}
// The device list alone never authorizes dispatch. Confirm it with -d.
struct UsbDiagnostic {
    message: &'static str,
    disconnected: bool,
    ready: bool,
}

fn missing_usb(list: &str) -> UsbDiagnostic {
    let mut wireless = false;
    let mut physical = 0;
    let mut state = "";
    for row in list.lines() {
        let mut fields = row.split_whitespace();
        let (Some(serial), Some(status)) = (fields.next(), fields.next()) else {
            continue;
        };
        if serial == "List" || serial.starts_with("emulator-") || serial == "*" {
            continue;
        }
        if serial.contains("_adb-tls-connect._tcp") || serial.contains(':') {
            wireless = true;
            continue;
        }
        physical += 1;
        state = status;
    }
    let message = match (physical, state, wireless) {
        (0, _, true) => "Виден только Wi-Fi. Проверьте USB-отладку и драйвер ADB.",
        (0, _, false) => "Нет USB-соединения. Подключите кабель с передачей данных, включите отладку по USB и проверьте драйвер ADB производителя.",
        (1, "unauthorized", _) => "Разблокируйте телефон и разрешите отладку по USB.",
        (1, "offline", _) => "Телефон не отвечает. Переподключите USB.",
        (1, _, _) => "Ожидание проводного соединения",
        _ => "Подключите только один телефон по USB.",
    };
    UsbDiagnostic {
        message,
        disconnected: physical == 0,
        ready: physical == 1 && state == "device",
    }
}
const BOARD: &str = "dev.phoneboard.panel";
const LEGACY: &str = "dev.phonebox.panel";

struct InstalledPanels {
    board: bool,
    legacy: bool,
}

impl InstalledPanels {
    fn parse(packages: &str) -> Self {
        let installed = |name| {
            packages
                .lines()
                .any(|line| line.strip_prefix("package:") == Some(name))
        };
        Self {
            board: installed(BOARD),
            legacy: installed(LEGACY),
        }
    }
    fn activities(&self) -> &'static [&'static str] {
        if self.board {
            &["dev.phoneboard.panel/.MainActivity"]
        } else if self.legacy {
            // The old activity can still connect to the agent to receive the upgrade notice.
            &[
                "dev.phonebox.panel/dev.phoneboard.panel.MainActivity",
                "dev.phonebox.panel/.MainActivity",
            ]
        } else {
            &[]
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Device {
    serial: String,
    transport: String,
}

#[derive(Default, Serialize)]
pub struct Status {
    pub message: &'static str,
    missing: bool,
    device: Option<Device>,
    #[serde(skip)]
    disconnected: bool,
}

impl Status {
    pub fn new(message: &'static str) -> Self {
        Self {
            message,
            ..Default::default()
        }
    }
}

// Require both an unambiguous wired device and a transport ID. Pin all
// subsequent commands to that connection, including after a long upload.
async fn select(adb: &impl Adb) -> Result<Device, Status> {
    let list = adb
        .exec(&["devices", "-l"])
        .await
        .map_err(|_| Status::new("Сервер ADB недоступен. Проверьте установку Platform Tools."))?;
    let diagnostic = missing_usb(&list);
    let unavailable = || Status {
        disconnected: diagnostic.disconnected,
        ..Status::new(diagnostic.message)
    };
    if !diagnostic.ready {
        return Err(unavailable());
    }
    let serial = adb
        .exec(&["-d", "get-serialno"])
        .await
        .map_err(|_| unavailable())?;
    let transport = list
        .lines()
        .find_map(|row| {
            let mut fields = row.split_whitespace();
            if fields.next()? != serial || fields.next()? != "device" {
                return None;
            }
            fields
                .find_map(|field| field.strip_prefix("transport_id:"))?
                .parse::<u64>()
                .ok()
        })
        .ok_or_else(unavailable)?;
    Ok(Device {
        serial,
        transport: transport.to_string(),
    })
}

impl Device {
    async fn command(&self, adb: &impl Adb, args: &[&str]) -> Result<String, String> {
        adb.exec(&[&["-t", self.transport.as_str()][..], args].concat())
            .await
    }

    async fn packages(&self, adb: &impl Adb) -> Result<InstalledPanels, &'static str> {
        self.command(adb, &["shell", "pm", "list", "packages", "dev.phone"])
            .await
            .map(|list| InstalledPanels::parse(&list))
            .map_err(|_| "Разблокируйте телефон и проверьте разрешение отладки по USB.")
    }

    async fn activities(&self, adb: &impl Adb) -> Result<&'static [&'static str], &'static str> {
        let activities = self.packages(adb).await?.activities();
        if activities.is_empty() {
            return Err("Панель не найдена. Выберите APK в разделе «Приложение».");
        }
        Ok(activities)
    }

    async fn open(
        &self,
        adb: &impl Adb,
        settings: Settings,
        activities: &[&str],
    ) -> Result<(), &'static str> {
        if settings.wake {
            self.command(adb, &["shell", "input", "keyevent", "KEYCODE_WAKEUP"])
                .await
                .map_err(|_| "Не удалось включить экран. Разблокируйте телефон вручную.")?;
            // Android keeps secure keyguards in place. Never send credentials.
            let _ = self
                .command(adb, &["shell", "wm", "dismiss-keyguard"])
                .await;
        }
        for activity in activities {
            if self
                .command(adb, &["shell", "am", "start", "-n", activity])
                .await
                .is_ok_and(|out| !out.contains("Error"))
            {
                return Ok(());
            }
        }
        Err("Не удалось запустить панель. Откройте приложение вручную.")
    }
}

async fn launch(
    adb: &impl Adb,
    settings: impl std::future::Future<Output = Settings>,
) -> Result<(), &'static str> {
    let device = select(adb).await.map_err(|s| s.message)?;
    let activities = device.activities(adb).await?;
    device.open(adb, settings.await, activities).await
}

pub async fn launch_panel(app: App) {
    let Some(service) = &app.usb else {
        return;
    };
    let Some(path) = tools::find(&service.dir).await else {
        return crate::desktop::error("ADB не найден.");
    };
    if let Err(message) = launch(&path, async { app.data.lock().await.usb_settings }).await {
        crate::desktop::error(message);
    } else {
        service.refresh.notify_one();
    }
}

#[derive(Default)]
struct Connection {
    owned: Option<Device>,
    auto_open_checked_for: Option<Device>,
    notice: Option<&'static str>,
}

impl Connection {
    async fn poll(
        &mut self,
        adb: &impl Adb,
        settings: impl std::future::Future<Output = Settings>,
    ) -> Status {
        let device = match select(adb).await {
            Ok(device) => device,
            Err(status) => {
                if status.disconnected {
                    *self = Self::default();
                }
                return status;
            }
        };
        let mut status = Status {
            device: Some(device.clone()),
            ..Default::default()
        };
        let Ok(rules) = device.command(adb, &["reverse", "--list"]).await else {
            status.message = "Проверьте разрешение USB-отладки и переподключите кабель.";
            return status;
        };
        match reverse_target(&rules) {
            Some(PORT) => {}
            Some(_) => {
                self.owned = None;
                status.message = "Порт 43821 занят на телефоне. Освободите его в приложении, которое создало правило.";
                return status;
            }
            None => {
                self.owned = None;
                if device
                    .command(adb, &["reverse", "--no-rebind", PORT, PORT])
                    .await
                    .is_err()
                {
                    status.message =
                        "Не удалось перенаправить порт 43821. Проверьте adb reverse --list.";
                    return status;
                }
                self.owned = Some(device.clone());
            }
        }
        if self.auto_open_checked_for.as_ref() != Some(&device) {
            let activities = match device.activities(adb).await {
                Ok(activities) => activities,
                Err(message) => {
                    status.message = message;
                    return status;
                }
            };
            let settings = settings.await;
            self.notice = if settings.auto_open {
                device.open(adb, settings, activities).await.err()
            } else {
                None
            };
            self.auto_open_checked_for = Some(device.clone());
        }
        status.message = self.notice.unwrap_or("USB подключён");
        status
    }

    async fn close(self, adb: &impl Adb) {
        if let Some(device) = self.owned {
            if device.command(adb, &["get-serialno"]).await.as_ref() != Ok(&device.serial) {
                return;
            }
            if let Ok(list) = device.command(adb, &["reverse", "--list"]).await {
                if reverse_target(&list) == Some(PORT) {
                    let _ = device.command(adb, &["reverse", "--remove", PORT]).await;
                }
            }
        }
    }
}

// Only a new authenticated panel session can grant access to a USB transport.
// Android may pause the socket while asleep, so keep its identity for wake-up.
pub async fn identify_panel(app: App, session: u64) {
    let Some(service) = &app.usb else { return };
    let Some(path) = tools::find(&service.dir).await else {
        return;
    };
    let Ok(device) = select(&path).await else {
        return;
    };
    let mut data = app.data.lock().await;
    if data.connected && *app.session.borrow() == session {
        data.panel_device = Some(device);
        if data.behavior.commands.is_some() {
            drop(data);
            let _ = power::update(&app, session, power::Action::Inspect).await;
        }
    }
}

async fn screen_transition(
    adb: &impl Adb,
    device: &Device,
    settings: crate::startup::Settings,
    locked: bool,
    still_current: impl std::future::Future<Output = bool>,
) {
    let key = match locked {
        true if settings.sleep_on_lock => "KEYCODE_SLEEP",
        false if settings.wake_on_unlock => "KEYCODE_WAKEUP",
        _ => return,
    };
    if select(adb).await.as_ref().ok() == Some(device) && still_current.await {
        let _ = device
            .command(adb, &["shell", "input", "keyevent", key])
            .await;
    }
}

pub async fn windows_transition(app: App, locked: bool) {
    let Some(service) = &app.usb else { return };
    let _guard = service.screen.lock().await;
    let (device, settings) = {
        let data = app.data.lock().await;
        let Some(device) = data.panel_device.clone() else {
            return;
        };
        (device, data.windows)
    };
    if !settings.sleep_on_lock && !settings.wake_on_unlock {
        return;
    }
    if let Some(path) = tools::find(&service.dir).await {
        screen_transition(&path, &device, settings, locked, async {
            let data = app.data.lock().await;
            data.panel_device.as_ref() == Some(&device)
                && data.windows.sleep_on_lock == settings.sleep_on_lock
                && data.windows.wake_on_unlock == settings.wake_on_unlock
                && crate::desktop::unlocked() != locked
        })
        .await;
    }
}

pub async fn run(app: App, mut stop: watch::Receiver<bool>) {
    let Some(service) = &app.usb else {
        return;
    };
    let mut connection = Connection::default();
    let mut path: Option<PathBuf> = None;
    loop {
        if path.as_ref().is_none_or(|p| !p.is_file()) {
            path = tools::find(&service.dir).await;
        }
        if connection.notice.is_some() && app.data.lock().await.connected {
            connection.notice = None;
        }
        let status = if let Some(path) = &path {
            connection
                .poll(path, async { app.data.lock().await.usb_settings })
                .await
        } else {
            Status {
                missing: true,
                ..Status::new("Совместимый ADB не найден")
            }
        };
        let delay = if status.missing { 10 } else { 3 };
        {
            let mut data = app.data.lock().await;
            if status.disconnected {
                data.incompatible_panel = None;
            }
            data.usb = status;
        }
        if *stop.borrow() {
            break;
        }
        tokio::select! {
            _=sleep(Duration::from_secs(delay))=>{},
            _=service.refresh.notified()=>connection.notice = None,
            _=stop.changed()=>break,
        }
    }
    if let Some(path) = path {
        connection.close(&path).await;
    }
}
#[test]
fn usb_launch_supports_in_place_upgrades_and_prefers_the_current_app() {
    let phone_box = "package:dev.phonebox.panel";
    let activities = InstalledPanels::parse(phone_box).activities();
    assert!(activities.contains(&"dev.phonebox.panel/.MainActivity"));
    assert!(activities.contains(&"dev.phonebox.panel/dev.phoneboard.panel.MainActivity"));
    assert_eq!(
        InstalledPanels::parse(&format!("{phone_box}\r\npackage:dev.phoneboard.panel"))
            .activities(),
        &["dev.phoneboard.panel/.MainActivity"]
    );
    assert!(InstalledPanels::parse("package:dev.phoneboard.panel.test")
        .activities()
        .is_empty());
}
#[test]
fn transport_diagnostics() {
    let wifi =
        "List of devices attached\nadb-ab-123._adb-tls-connect._tcp device product:RMX3301\n";
    assert!(missing_usb(wifi).disconnected);
    assert!(missing_usb("").disconnected);
    assert!(!missing_usb("123 device").disconnected);
    assert!(missing_usb(wifi).message.contains("Wi-Fi"));
    assert!(missing_usb(&format!("{wifi}0123 unauthorized"))
        .message
        .contains("Разблокируйте"));
    assert!(missing_usb("123 offline").message.contains("не отвечает"));
    assert!(missing_usb("123 device\n456 device")
        .message
        .contains("только один"));
}
#[test]
fn reverse_rules() {
    assert_eq!(
        reverse_target("UsbFfs tcp:43821 tcp:9000\n"),
        Some("tcp:9000")
    );
    assert_eq!(reverse_target("UsbFfs tcp:8080 tcp:43821"), None);
    assert_eq!(reverse_target("tcp:43821 tcp:43821"), Some(PORT));
}
