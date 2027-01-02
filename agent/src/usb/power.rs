use super::{select, tools, Adb, App, Device};
use serde::{Deserialize, Serialize};

const SETTINGS: [(&str, &str, &str); 2] = [
    ("secure", "screensaver_enabled", "0"),
    ("global", "stay_on_while_plugged_in", "15"),
];
const FAILED: &str =
    "Не удалось проверить питание. Проверьте разрешения ADB и оставшиеся изменения.";
const CHANGED: &str = "Не удалось подтвердить телефон. Переподключите привязанную панель по USB.";

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Original(pub [Option<String>; 2]);

impl Original {
    pub fn is_empty(&self) -> bool {
        self.0.iter().all(Option::is_none)
    }
}

async fn verify(adb: &impl Adb, device: &Device, id: &str) -> Result<(), &'static str> {
    if select(adb).await.as_ref().ok() != Some(device) {
        return Err(CHANGED);
    }
    for package in ["dev.phoneboard.panel", "dev.phonebox.panel"] {
        let path = format!("/sdcard/Android/data/{package}/files/panel-id");
        if device
            .command(adb, &["shell", "cat", &path])
            .await
            .as_deref()
            == Ok(id)
        {
            return Ok(());
        }
    }
    Err(CHANGED)
}

async fn read(adb: &impl Adb, device: &Device, index: usize) -> Result<String, &'static str> {
    let (scope, key, _) = SETTINGS[index];
    device
        .command(adb, &["shell", "settings", "get", scope, key])
        .await
        .ok()
        .filter(|v| v == "null" || v.parse::<u32>().is_ok())
        .ok_or(FAILED)
}

pub(super) async fn change<F: std::future::Future<Output = Result<(), &'static str>>>(
    adb: &impl Adb,
    device: &Device,
    id: &str,
    enable: bool,
    saved: &mut Original,
    persist: impl Fn(Original) -> F,
) -> Result<bool, &'static str> {
    verify(adb, device, id).await?;
    if enable {
        if !saved.is_empty() {
            return Err("Сначала восстановите прежние параметры питания.");
        }
        for (i, (_, _, target)) in SETTINGS.iter().enumerate() {
            let initial = read(adb, device, i).await?;
            if initial != *target {
                saved.0[i] = Some(initial)
            }
        }
    }
    // Commit recovery data before writing either setting, including partial failures.
    persist(saved.clone()).await?;
    for (i, (scope, key, target)) in SETTINGS.into_iter().enumerate() {
        let Some(before) = saved.0[i].as_deref() else {
            continue;
        };
        let (expected, value) = if enable {
            (before, target)
        } else {
            (target, before)
        };
        verify(adb, device, id).await?;
        if read(adb, device, i).await? == expected {
            let args = if value == "null" {
                vec!["shell", "settings", "delete", scope, key]
            } else {
                vec!["shell", "settings", "put", scope, key, value]
            };
            device.command(adb, &args).await.map_err(|_| FAILED)?;
            if read(adb, device, i).await? != value {
                return Err(FAILED);
            }
        }
        if !enable {
            saved.0[i] = None;
            persist(saved.clone()).await?;
        }
    }
    let active = active(adb, device).await?;
    if enable && !active {
        return Err(FAILED);
    }
    Ok(active)
}

async fn active(adb: &impl Adb, device: &Device) -> Result<bool, &'static str> {
    Ok(read(adb, device, 0).await? == "0" && read(adb, device, 1).await? == "15")
}

pub async fn update(
    app: &App,
    session: u64,
    action: Option<(bool, bool)>,
) -> Result<(), &'static str> {
    let service = app.usb.as_ref().ok_or("Для питания нужен ADB.")?;
    let _guard = service.busy.lock().await;
    let adb = tools::find(&service.dir).await.ok_or(FAILED)?;
    let (device, id, mut original) = {
        let s = app.data.lock().await;
        if !s.connected || *app.session.borrow() != session || s.behavior.commands.is_none() {
            return Err(CHANGED);
        }
        (
            s.panel_device.clone().ok_or(CHANGED)?,
            s.behavior.current.clone().ok_or(CHANGED)?,
            s.behavior.device().ok_or(CHANGED)?.original.clone(),
        )
    };
    let result = if let Some((enable, restore)) = action {
        change(&adb, &device, &id, enable, &mut original, |saved| async {
            let mut s = app.data.lock().await;
            if !s.connected || *app.session.borrow() != session {
                return Err(CHANGED);
            }
            let mut next = s.behavior.clone();
            if !restore {
                next.power = enable;
            }
            next.review = false;
            let entry = next.devices.get_mut(&id).ok_or(CHANGED)?;
            entry.original = saved;
            entry.power = None;
            next.save(&s.db).map_err(|_| "Ошибка сохранения в SQLite")?;
            s.behavior = next;
            Ok(())
        })
        .await
    } else {
        verify(&adb, &device, &id).await?;
        active(&adb, &device).await
    };
    let mut s = app.data.lock().await;
    if *app.session.borrow() != session {
        return Err(CHANGED);
    }
    s.behavior.devices.get_mut(&id).ok_or(CHANGED)?.power = result.ok();
    result.map(|_| ())
}
