use super::apk::install;
use super::*;
use std::cell::RefCell;

#[derive(Default)]
struct Phone {
    power: RefCell<[String; 2]>,
    refuse_screensaver: bool,
    devices: String,
    reverse: RefCell<String>,
    launches: RefCell<Vec<String>>,
    screen: RefCell<Vec<String>>,
    packages: Option<String>,
    installs: RefCell<Vec<Vec<u8>>>,
    signature_error: bool,
    packages_read: std::cell::Cell<bool>,
}

impl Adb for Phone {
    async fn exec(&self, args: &[&str]) -> Result<String, String> {
        let result = match args {
            ["-t", "7", "shell", "cat", "/sdcard/Android/data/dev.phoneboard.panel/files/panel-id"] => {
                "installation"
            }
            ["-t", "7", "shell", "cat", _] => return Err("missing".into()),
            ["-t", "7", "shell", "settings", op, scope, key, rest @ ..] => {
                let index = match (*scope, *key) {
                    ("secure", "screensaver_enabled") => 0,
                    ("global", "stay_on_while_plugged_in") => 1,
                    _ => panic!("unexpected setting"),
                };
                match *op {
                    "put" if index == 0 && self.refuse_screensaver => return Err("denied".into()),
                    "get" => return Ok(self.power.borrow()[index].clone()),
                    "put" => self.power.borrow_mut()[index] = rest[0].into(),
                    "delete" => self.power.borrow_mut()[index] = "null".into(),
                    _ => panic!("unexpected operation"),
                }
                ""
            }
            ["devices", "-l"] => return Ok(format!("List of devices attached\n{}", self.devices)),
            ["-d", "get-serialno"] | ["-t", "7", "get-serialno"] => "AB123",
            ["-t", "7", "reverse", "--list"] => return Ok(self.reverse.borrow().clone()),
            ["-t", "7", "reverse", "--no-rebind", PORT, PORT] => {
                assert!(self.reverse.borrow().is_empty());
                *self.reverse.borrow_mut() = "UsbFfs tcp:43821 tcp:43821".into();
                ""
            }
            ["-t", "7", "reverse", "--remove", PORT] => {
                self.reverse.borrow_mut().clear();
                ""
            }
            ["-t", "7", "shell", "pm", "list", "packages", "dev.phone"] => {
                self.packages_read.set(true);
                self.packages
                    .as_deref()
                    .unwrap_or("package:dev.phoneboard.panel")
            }
            ["-t", "7", "install", "-r", path] => {
                if self.signature_error {
                    return Err(
                        "Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE: signatures do not match]"
                            .into(),
                    );
                }
                self.installs
                    .borrow_mut()
                    .push(std::fs::read(path).unwrap());
                "Performing Streamed Install\nSuccess"
            }
            ["-t", "7", "shell", "am", "start", "-n", name] => {
                self.launches.borrow_mut().push(name.to_string());
                "Starting: Intent"
            }
            ["-t", "7", "shell", "input", "keyevent", "KEYCODE_SLEEP"] => {
                self.screen.borrow_mut().push("sleep".into());
                ""
            }
            ["-t", "7", "shell", "input", "keyevent", "KEYCODE_WAKEUP"] => {
                self.screen.borrow_mut().push("wake".into());
                ""
            }
            ["-t", "7", "shell", "wm", "dismiss-keyguard"] => {
                self.screen.borrow_mut().push("dismiss".into());
                ""
            }
            _ => panic!("Unexpected ADB command {args:?}"),
        };
        Ok(result.into())
    }
}

const USB: &str = "AB123 device product:test model:Pixel transport_id:7";

#[tokio::test]
async fn power_restores_no_settings_after_a_refusal_before_the_first_write() {
    let phone = Phone {
        devices: USB.into(),
        power: RefCell::new(["1".into(), "2".into()]),
        refuse_screensaver: true,
        ..Default::default()
    };
    let device = select(&phone).await.unwrap_or_else(|_| panic!());
    let mut saved = power::Original::default();
    assert!(power::change(
        &phone,
        &device,
        "installation",
        true,
        &mut saved,
        |_| async { Ok(()) }
    )
    .await
    .is_err());
    phone.power.borrow_mut()[1] = "15".into();
    power::change(
        &phone,
        &device,
        "installation",
        false,
        &mut saved,
        |_| async { Ok(()) },
    )
    .await
    .unwrap();
    assert_eq!(*phone.power.borrow(), ["1", "15"]);
}

#[tokio::test]
async fn power_restores_only_unchanged_settings_on_the_original_phone() {
    let phone = Phone {
        devices: USB.into(),
        power: RefCell::new(["null".into(), "2".into()]),
        ..Default::default()
    };
    let device = select(&phone).await.unwrap_or_else(|_| panic!());
    let mut saved = power::Original::default();
    assert!(
        power::change(&phone, &device, "other", true, &mut saved, |_| async {
            Ok(())
        })
        .await
        .is_err()
    );
    assert_eq!(*phone.power.borrow(), ["null", "2"]);
    power::change(
        &phone,
        &device,
        "installation",
        true,
        &mut saved,
        |_| async { Ok(()) },
    )
    .await
    .unwrap();
    assert_eq!(*phone.power.borrow(), ["0", "15"]);
    phone.power.borrow_mut()[1] = "1".into();
    power::change(
        &phone,
        &device,
        "installation",
        false,
        &mut saved,
        |_| async { Ok(()) },
    )
    .await
    .unwrap();
    assert_eq!(*phone.power.borrow(), ["null", "1"]);
    assert!(saved.is_empty());
}

#[tokio::test]
async fn windows_transitions_only_affect_the_selected_phone_and_never_dismiss_keyguard() {
    let phone = Phone {
        devices: USB.into(),
        ..Default::default()
    };
    let device = select(&phone).await.unwrap_or_else(|_| panic!());
    for (sleep_on_lock, wake_on_unlock, expected) in [
        (false, false, vec![]),
        (true, false, vec!["sleep"]),
        (false, true, vec!["wake"]),
        (true, true, vec!["sleep", "wake"]),
    ] {
        phone.screen.borrow_mut().clear();
        let settings = crate::startup::Settings {
            sleep_on_lock,
            wake_on_unlock,
            ..Default::default()
        };
        for locked in [true, false] {
            screen_transition(&phone, &device, settings, locked, async { true }).await;
        }
        screen_transition(&phone, &device, settings, true, async { false }).await;
        let mut replaced = device.clone();
        replaced.transport = "8".into();
        screen_transition(&phone, &replaced, settings, false, async { true }).await;
        assert_eq!(*phone.screen.borrow(), expected);
    }
}

#[tokio::test]
async fn respects_changes_made_while_android_lists_the_packages() {
    let phone = Phone {
        devices: USB.into(),
        ..Default::default()
    };
    let mut connection = Connection::default();
    connection
        .poll(&phone, async {
            Settings {
                auto_open: !phone.packages_read.get(),
                wake: true,
            }
        })
        .await;
    assert!(phone.screen.borrow().is_empty() && phone.launches.borrow().is_empty());
}

#[tokio::test]
async fn manual_mode_still_reports_a_missing_apk() {
    let mut phone = Phone {
        devices: USB.into(),
        packages: Some(String::new()),
        ..Default::default()
    };
    let mut connection = Connection::default();
    let settings = Settings {
        auto_open: false,
        wake: true,
    };
    assert!(connection
        .poll(&phone, async { settings })
        .await
        .message
        .contains("APK"));
    phone.packages = None;
    assert_eq!(
        connection.poll(&phone, async { settings }).await.message,
        "USB подключён"
    );
    assert!(phone.launches.borrow().is_empty() && phone.screen.borrow().is_empty());
}

#[tokio::test]
#[ignore = "requires a trusted local Platform Tools ZIP (only adb version is run)"]
async fn prepares_platform_tools_and_reuses_the_local_copy() {
    let archive = std::fs::read(std::env::var_os("PHONEBOARD_TEST_TOOLS_ZIP").unwrap()).unwrap();
    let profile = std::env::temp_dir().join(crate::random().unwrap());
    std::fs::create_dir(&profile).unwrap();
    let path = std::env::var_os("PATH");
    assert!(tools::prepare_archive(&profile, vec![0; 32]).await.is_err());
    assert_eq!(std::fs::read_dir(&profile).unwrap().count(), 0);
    tools::prepare_archive(&profile, archive).await.unwrap();
    assert_eq!(
        tools::find(&profile).await,
        Some(profile.join("platform-tools/adb.exe"))
    );
    assert_eq!(std::env::var_os("PATH"), path);
    std::fs::remove_dir_all(profile).unwrap();
}

#[tokio::test]
async fn first_install_while_connected_starts_the_panel_once() {
    let mut phone = Phone {
        devices: USB.into(),
        packages: Some(String::new()),
        ..Default::default()
    };
    let mut connection = Connection::default();
    let settings = Settings {
        auto_open: true,
        wake: false,
    };
    assert!(connection
        .poll(&phone, async { settings })
        .await
        .message
        .contains("APK"));
    phone.packages = Some("package:dev.phonebox.panel".into());
    for _ in 0..2 {
        assert_eq!(
            connection.poll(&phone, async { settings }).await.message,
            "USB подключён"
        );
    }
    assert_eq!(
        *phone.launches.borrow(),
        ["dev.phonebox.panel/dev.phoneboard.panel.MainActivity"]
    );
}

#[tokio::test]
async fn installs_real_panel_apks_only_on_the_confirmed_phone_and_matching_package() {
    let apk = |variant: &str| {
        std::fs::read(format!(
            "../android/app/build/outputs/apk/{variant}/debug/app-{variant}-debug.apk"
        ))
        .expect("assembleDebug before testing the APKs")
    };
    let board = apk("board");
    let legacy = apk("upgrade");
    let dir = std::env::temp_dir().join(crate::random().unwrap());
    std::fs::create_dir(&dir).unwrap();
    let mut phone = Phone {
        devices: USB.into(),
        packages: Some(String::new()),
        ..Default::default()
    };
    let mut target = Device {
        serial: "AB123".into(),
        transport: "7".into(),
    };
    if let Some(previous) = std::env::var_os("PHONEBOARD_08_APKS") {
        for (file, installed) in [
            ("PhoneBoard-debug.apk", ""),
            (
                "PhoneBoard-PhoneBox-upgrade-debug.apk",
                "package:dev.phonebox.panel",
            ),
        ] {
            phone.packages = Some(installed.into());
            let old = std::fs::read(PathBuf::from(&previous).join(file)).unwrap();
            let error = install(&phone, &dir, &target, &old).await.unwrap_err();
            assert!(error.contains("0.9"));
            assert!(phone.installs.borrow().is_empty());
        }
        phone.packages = Some(String::new());
    }
    install(&phone, &dir, &target, &board).await.unwrap();
    phone.packages = Some("package:dev.phonebox.panel".into());
    assert!(install(&phone, &dir, &target, &board)
        .await
        .unwrap_err()
        .contains("Phone Box"));
    install(&phone, &dir, &target, &legacy).await.unwrap();
    target.transport = "5".into();
    assert!(install(&phone, &dir, &target, &legacy).await.is_err());
    target.transport = "7".into();
    assert!(install(&phone, &dir, &target, b"dev.phonebox.panel")
        .await
        .is_err());
    phone.signature_error = true;
    assert!(install(&phone, &dir, &target, &legacy)
        .await
        .unwrap_err()
        .contains("подпис"));
    assert_eq!(*phone.installs.borrow(), [board, legacy]);
    std::fs::remove_dir(dir).unwrap();
}

#[tokio::test]
async fn opens_once_per_usb_connection_and_preserves_manual_launch() {
    let mut phone = Phone {
        devices: USB.into(),
        ..Default::default()
    };
    let mut connection = Connection::default();
    let mut settings = Settings {
        auto_open: true,
        wake: false,
    };
    for _ in 0..2 {
        assert!(connection
            .poll(&phone, async { settings })
            .await
            .device
            .is_some());
    }
    assert_eq!(
        *phone.launches.borrow(),
        ["dev.phoneboard.panel/.MainActivity"]
    );
    assert!(phone.screen.borrow().is_empty());
    phone.devices.clear();
    phone.reverse.borrow_mut().clear();
    connection.poll(&phone, async { settings }).await;
    settings.auto_open = false;
    settings.wake = true;
    phone.devices = USB.into();
    connection.poll(&phone, async { settings }).await;
    assert!(!phone.reverse.borrow().is_empty());
    assert_eq!(phone.launches.borrow().len(), 1);
    assert!(phone.screen.borrow().is_empty());
    launch(&phone, async { settings }).await.unwrap();
    assert_eq!(phone.launches.borrow().len(), 2);
    assert_eq!(*phone.screen.borrow(), ["wake", "dismiss"]);
    connection.close(&phone).await;
    assert!(phone.reverse.borrow().is_empty());
}

#[tokio::test]
async fn refuses_ambiguous_devices_and_leaves_foreign_rules_alone() {
    let settings = Settings {
        auto_open: true,
        wake: false,
    };
    let mut phone = Phone::default();
    for (devices, reason) in [
        ("192.0.2.1:5555 device transport_id:7".into(), "Wi-Fi"),
        ("AB123 unauthorized transport_id:7".into(), "Разблокируйте"),
        (format!("{USB}\nXYZ offline transport_id:8"), "только один"),
    ] {
        phone.devices = devices;
        let status = Connection::default().poll(&phone, async { settings }).await;
        assert!(
            status.device.is_none() && status.message.contains(reason),
            "{}",
            status.message
        );
    }
    assert!(phone.launches.borrow().is_empty());
    phone.devices = USB.into();
    for target in ["tcp:9000", PORT] {
        let mut connection = Connection::default();
        let rule = format!("UsbFfs tcp:43821 {target}");
        *phone.reverse.borrow_mut() = rule.clone();
        let status = connection.poll(&phone, async { settings }).await;
        assert_eq!(status.message.contains("занят"), target != "tcp:43821");
        connection.close(&phone).await;
        assert_eq!(*phone.reverse.borrow(), rule);
    }
}
