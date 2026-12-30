use crate::App;
use std::{path::PathBuf, process::Stdio, time::Duration};
use tokio::{
    process::Command,
    sync::watch,
    time::{sleep, timeout},
};
const PORT: &str = "tcp:43821";
fn find() -> Option<PathBuf> {
    let env = std::env::var_os("PATH").unwrap_or_default();
    std::env::split_paths(&env)
        .filter(|p| p.is_absolute())
        .map(|p| p.join("adb.exe"))
        .chain(
            ["ANDROID_HOME", "ANDROID_SDK_ROOT"]
                .into_iter()
                .filter_map(std::env::var_os)
                .map(|p| PathBuf::from(p).join("platform-tools/adb.exe")),
        )
        .chain(
            std::env::var_os("LOCALAPPDATA")
                .map(|p| PathBuf::from(p).join("Android/Sdk/platform-tools/adb.exe")),
        )
        .find(|p| p.is_file())
}
async fn adb(path: &PathBuf, args: &[&str]) -> Option<String> {
    let mut c = Command::new(path);
    // -d selects a physical USB transport and fails if ambiguous. Never pick Wi-Fi.
    c.args(["-d"])
        .args(args)
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .creation_flags(0x08000000);
    let o = timeout(Duration::from_secs(4), c.output())
        .await
        .ok()?
        .ok()?;
    o.status
        .success()
        .then(|| String::from_utf8_lossy(&o.stdout).trim().to_owned())
}
fn reverse_target(list: &str) -> Option<&str> {
    list.lines().find_map(|line| {
        let mut words = line.split_whitespace().rev();
        let dest = words.next()?;
        (words.next()? == PORT).then_some(dest)
    })
}
// The device list is diagnostic only. A network serial must never be used
// for forwarding, command dispatch, or deciding which phone to start.
struct UsbDiagnostic {
    message: &'static str,
    disconnected: bool,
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
        (0, _, false) => "Нет USB-соединения. Проверьте кабель, отладку и драйвер ADB.",
        (1, "unauthorized", _) => "Разблокируйте телефон и разрешите отладку по USB.",
        (1, "offline", _) => "Телефон не отвечает. Переподключите USB.",
        (1, _, _) => "Ожидание проводного соединения",
        _ => "Подключите только один телефон по USB.",
    };
    UsbDiagnostic {
        message,
        disconnected: physical == 0,
    }
}
fn panel_activities(packages: &str) -> &'static [&'static str] {
    let installed = |name| packages.lines().any(|line| line == name);
    if installed("package:dev.phoneboard.panel") {
        &["dev.phoneboard.panel/.MainActivity"]
    } else if installed("package:dev.phonebox.panel") {
        // The old activity can still connect to the agent to receive the upgrade notice.
        &[
            "dev.phonebox.panel/dev.phoneboard.panel.MainActivity",
            "dev.phonebox.panel/.MainActivity",
        ]
    } else {
        &[]
    }
}

pub async fn launch_panel() {
    let Some(path) = find() else {
        crate::desktop::error("ADB не найден.");
        return;
    };
    let packages = adb(&path, &["shell", "pm", "list", "packages", "dev.phone"]).await;
    for activity in panel_activities(packages.as_deref().unwrap_or_default()) {
        if adb(&path, &["shell", "am", "start", "-n", activity])
            .await
            .is_some_and(|output| !output.contains("Error"))
        {
            return;
        }
    }
    crate::desktop::error("Проверьте USB-отладку и установку APK на выбранном телефоне.");
}
pub async fn run(app: App, mut stop: watch::Receiver<bool>) {
    let Some(path) = find() else {
        app.data.lock().await.adb = "ADB не найден".into();
        return;
    };
    let mut owned = None;
    loop {
        let mut status;
        let mut disconnected = false;
        if let Some(serial) = adb(&path, &["get-serialno"])
            .await
            .filter(|s| !s.is_empty() && s != "unknown")
        {
            status = "Проверьте разрешение USB-отладки";
            if let Some(list) = adb(&path, &["reverse", "--list"]).await {
                status = match reverse_target(&list) {
                    Some(PORT) => "USB подключён",
                    Some(_) => "Порт 43821 занят на телефоне",
                    None => {
                        if adb(&path, &["reverse", "--no-rebind", PORT, PORT])
                            .await
                            .is_some()
                        {
                            owned = Some(serial);
                            "USB подключён"
                        } else {
                            "Ошибка настройки USB"
                        }
                    }
                }
            }
        } else {
            status = match adb(&path, &["devices", "-l"]).await {
                Some(list) => {
                    let diagnostic = missing_usb(&list);
                    disconnected = diagnostic.disconnected;
                    diagnostic.message
                }
                None => "Сервер ADB недоступен",
            };
        }
        {
            let mut data = app.data.lock().await;
            if disconnected {
                data.incompatible_panel = None;
            }
            data.adb = status.into();
        }
        if *stop.borrow() {
            break;
        }
        tokio::select! {_=sleep(Duration::from_secs(4))=>{},_=stop.changed()=>break}
    }
    if owned.is_some() && adb(&path, &["get-serialno"]).await == owned {
        if let Some(list) = adb(&path, &["reverse", "--list"]).await {
            if reverse_target(&list) == Some(PORT) {
                adb(&path, &["reverse", "--remove", PORT]).await;
            }
        }
    }
}
#[test]
fn usb_launch_supports_in_place_upgrades_and_prefers_the_current_app() {
    let phone_box = "package:dev.phonebox.panel";
    let activities = panel_activities(phone_box);
    assert!(activities.contains(&"dev.phonebox.panel/.MainActivity"));
    assert!(activities.contains(&"dev.phonebox.panel/dev.phoneboard.panel.MainActivity"));
    assert_eq!(
        panel_activities(&format!("{phone_box}\r\npackage:dev.phoneboard.panel")),
        &["dev.phoneboard.panel/.MainActivity"]
    );
    assert!(panel_activities("package:dev.phoneboard.panel.test").is_empty());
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
