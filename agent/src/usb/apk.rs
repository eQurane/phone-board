use super::{select, tools, Adb, Device, Service, BOARD, LEGACY};
use std::{
    io::{Cursor, Read},
    path::{Path, PathBuf},
};
use tokio::io::AsyncWriteExt;

const TEMP_ERROR: &str = "Не удалось сохранить временный APK в профиле Phone Board.";

fn package(apk: &[u8]) -> Option<(String, i64)> {
    let mut archive = zip::ZipArchive::new(Cursor::new(apk)).ok()?;
    let entry = archive.by_name("AndroidManifest.xml").ok()?;
    let mut data = Vec::new();
    entry.take(1024 * 1024 + 1).read_to_end(&mut data).ok()?;
    if data.len() > 1024 * 1024 {
        return None;
    }
    let root = asc_axml::parse_tree(&data, None).ok()?;
    if root.name != "manifest" {
        return None;
    }
    let id = root.plain("package")?.value.clone();
    let version = root.android("versionCode")?.as_int()?;
    Some((id, version))
}

struct TemporaryApk(PathBuf);
impl Drop for TemporaryApk {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

pub(super) async fn install(
    adb: &impl Adb,
    dir: &Path,
    target: &Device,
    bytes: &[u8],
) -> Result<(), &'static str> {
    let (id, version) =
        package(bytes).ok_or("Не удалось прочитать APK. Выберите целый файл приложения.")?;
    if id != BOARD && id != LEGACY {
        return Err("Этот APK не относится к Phone Board или Phone Box.");
    }
    // Both application IDs first support panel protocol 10 in version code 9.
    if version < 9 {
        return Err("Устаревший APK. Выберите файл из сборки Phone Board 0.9 для этого телефона.");
    }
    let device = select(adb).await.map_err(|s| s.message)?;
    if device != *target {
        return Err("USB-подключение изменилось. Проверьте телефон и выберите APK заново.");
    }
    let packages = device.packages(adb).await?;
    if id == BOARD && packages.legacy && !packages.board {
        return Err(
            "Установлен Phone Box. Выберите APK обновления Phone Box (dev.phonebox.panel).",
        );
    }
    if id == LEGACY && !packages.legacy {
        return Err("Phone Box не найден. Выберите APK Phone Board (dev.phoneboard.panel).");
    }

    let path = dir.join(format!(
        "install-{}.apk",
        crate::random().map_err(|_| TEMP_ERROR)?
    ));
    let mut file = tokio::fs::File::create_new(&path)
        .await
        .map_err(|_| TEMP_ERROR)?;
    let temp = TemporaryApk(path);
    file.write_all(bytes).await.map_err(|_| TEMP_ERROR)?;
    file.flush().await.map_err(|_| TEMP_ERROR)?;
    drop(file);
    let result = device
        .command(adb, &["install", "-r", temp.0.to_str().ok_or(TEMP_ERROR)?])
        .await;
    let error = match result {
        Ok(out) if out.lines().any(|line| line.trim() == "Success") => return Ok(()),
        Ok(out) | Err(out) => out,
    };
    Err(
        if error.contains("UPDATE_INCOMPATIBLE")
            || error.contains("signature")
            || error.contains("CERTIFICATE")
        {
            "Подпись APK не подходит. Найдите сборку с прежней подписью. Не удаляйте приложение."
        } else if error.contains("VERSION_DOWNGRADE") {
            "На телефоне более новая версия. Выберите актуальный APK."
        } else if error.contains("USER_RESTRICTED") {
            "Установка запрещена. Проверьте разрешение установки по USB и подтверждение на телефоне."
        } else {
            "Не удалось подтвердить установку. Проверьте USB, совместимость APK и сообщение Android."
        },
    )
}

impl Service {
    pub async fn install(&self, target: Device, bytes: &[u8]) -> Result<(), &'static str> {
        let _guard = self
            .busy
            .try_lock()
            .map_err(|_| "Дождитесь завершения операции с ADB.")?;
        let path = tools::find(&self.dir)
            .await
            .ok_or("Совместимый ADB не найден.")?;
        install(&path, &self.dir, &target, bytes).await
    }
}
