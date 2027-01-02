use super::Adb;
use anyhow::{ensure, Result};
use std::{
    env, fs,
    io::{Cursor, Read},
    path::{Path, PathBuf},
    time::Duration,
};

const DOWNLOAD: &str = "https://dl.google.com/android/repository/platform-tools-latest-windows.zip";
const MIB: u64 = 1024 * 1024;

async fn compatible(path: &PathBuf) -> bool {
    if !path.is_absolute() || !path.is_file() {
        return false;
    }
    let Ok(output) = path.exec(&["version"]).await else {
        return false;
    };
    output
        .lines()
        .next()
        .and_then(|line| line.strip_prefix("Android Debug Bridge version 1.0."))
        .and_then(|n| n.parse::<u32>().ok())
        .is_some_and(|n| n >= 41)
}

pub async fn find(dir: &Path) -> Option<PathBuf> {
    let path = env::var_os("PATH").unwrap_or_default();
    let sdk = ["ANDROID_HOME", "ANDROID_SDK_ROOT"]
        .into_iter()
        .filter_map(env::var_os)
        .map(PathBuf::from)
        .chain(env::var_os("LOCALAPPDATA").map(|p| PathBuf::from(p).join("Android/Sdk")));
    let candidates = env::split_paths(&path)
        .map(|p| p.join("adb.exe"))
        .chain(sdk.map(|p| p.join("platform-tools/adb.exe")))
        .chain([dir.join("platform-tools/adb.exe")]);
    for candidate in candidates {
        if compatible(&candidate).await {
            return Some(candidate);
        }
    }
    None
}

async fn fetch() -> Result<Vec<u8>> {
    let client = reqwest::Client::builder()
        .https_only(true)
        .timeout(Duration::from_secs(120))
        .build()?;
    let mut response = client.get(DOWNLOAD).send().await?.error_for_status()?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        ensure!(bytes.len() + chunk.len() <= 64 * MIB as usize);
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

pub(crate) fn checksum(path: &Path) -> std::io::Result<String> {
    use sha2::{Digest, Sha256};
    let mut hash = Sha256::new();
    std::io::copy(&mut fs::File::open(path)?, &mut hash)?;
    Ok(hex::encode(hash.finalize()))
}

fn unpack(bytes: &[u8], folder: &Path) -> Result<()> {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes))?;
    let mut remaining = 192 * MIB;
    let mut installed = std::collections::BTreeMap::new();
    for i in 0..archive.len() {
        let entry = archive.by_index(i)?;
        if entry.is_dir() {
            continue;
        }
        let name = entry
            .enclosed_name()
            .ok_or_else(|| anyhow::anyhow!("Invalid ZIP path"))?;
        let relative = name.strip_prefix("platform-tools")?;
        ensure!(relative
            .components()
            .all(|part| matches!(part, std::path::Component::Normal(_))));
        ensure!(!entry.is_symlink() && entry.size() <= remaining);
        let path = folder.join(relative);
        fs::create_dir_all(path.parent().unwrap())?;
        let mut file = fs::File::create_new(&path)?;
        let written = std::io::copy(&mut entry.take(remaining + 1), &mut file)?;
        ensure!(written <= remaining);
        remaining -= written;
        drop(file);
        installed.insert(relative.to_owned(), checksum(&path)?);
    }
    serde_json::to_writer(
        fs::File::create_new(folder.join(super::TOOLS_LIST))?,
        &installed,
    )?;
    Ok(())
}

struct Staging(PathBuf);
impl Drop for Staging {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub async fn download(dir: &Path) -> Result<(), &'static str> {
    let bytes = fetch().await.map_err(|_| "Не удалось загрузить Platform Tools с сайта Google. Проверьте интернет или установите ADB вручную.")?;
    prepare_archive(dir, bytes).await
}

pub(super) async fn prepare_archive(dir: &Path, bytes: Vec<u8>) -> Result<(), &'static str> {
    let dir = dir.to_path_buf();
    let staging = tokio::task::spawn_blocking(move || -> Result<Staging> {
        let path = dir.join(format!("platform-tools-{}.tmp", crate::random()?));
        fs::create_dir(&path)?;
        let staging = Staging(path);
        unpack(&bytes, &staging.0)?;
        Ok(staging)
    })
    .await
    .ok()
    .and_then(Result::ok)
    .ok_or(
        "Не удалось распаковать Platform Tools. Проверьте свободное место и повторите загрузку.",
    )?;
    if !compatible(&staging.0.join("adb.exe")).await {
        return Err("Загруженный ADB не запускается. Повторите загрузку или установите инструменты вручную.");
    }
    let destination = staging.0.with_file_name("platform-tools");
    fs::rename(&staging.0, destination).map_err(|_| "Не удалось сохранить Platform Tools. Проверьте каталог platform-tools в профиле Phone Board.")
}
