use anyhow::{ensure, Result};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use windows::{
    core::{Interface, HSTRING},
    Win32::{System::Com::*, UI::Shell::*},
};

#[derive(Default, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Settings {
    pub autostart: bool,
    pub open_editor: bool,
    pub sleep_on_lock: bool,
    pub wake_on_unlock: bool,
}

impl Settings {
    pub fn load(db: &Connection) -> Result<Self> {
        let raw: Option<String> = db
            .query_row("SELECT data FROM kv WHERE name='windows'", [], |row| {
                row.get(0)
            })
            .optional()?;
        Ok(raw
            .map(|v| serde_json::from_str(&v))
            .transpose()?
            .unwrap_or_default())
    }

    pub fn save(self, db: &Connection) -> Result<()> {
        db.execute(
            "INSERT OR REPLACE INTO kv VALUES ('windows', ?1)",
            [serde_json::to_string(&self)?],
        )?;
        Ok(())
    }
}

fn startup_dir() -> Result<PathBuf> {
    unsafe {
        let folder = SHGetKnownFolderPath(&FOLDERID_Startup, KF_FLAG_DEFAULT, None)?;
        let path = folder.to_hstring();
        CoTaskMemFree(Some(folder.0.cast()));
        Ok(PathBuf::from(path.to_os_string()))
    }
}

const OWNER: &str = "Phone Board · Windows startup";
const ARG: &str = "--autostart";

pub fn shortcut(test_dir: Option<&Path>, enabled: bool) -> Result<()> {
    unsafe {
        CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
        let result = update_link(test_dir, enabled);
        CoUninitialize();
        result
    }
}

pub fn shortcut_path(test_dir: Option<&Path>) -> Result<PathBuf> {
    let folder = match test_dir {
        Some(dir) => dir.to_owned(),
        None => startup_dir()?,
    };
    Ok(folder.join("Phone Board.lnk"))
}

unsafe fn update_link(test_dir: Option<&Path>, enabled: bool) -> Result<()> {
    let path = shortcut_path(test_dir)?;
    let name = HSTRING::from(path.as_path());
    let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
    let file: IPersistFile = link.cast()?;
    if path.try_exists()? {
        ensure!(!path.is_symlink());
        file.Load(&name, STGM_READ)?;
        let mut description = [0; 256];
        let mut args = [0; 256];
        link.GetDescription(&mut description)?;
        link.GetArguments(&mut args)?;
        ensure!(
            description
                .iter()
                .copied()
                .take_while(|c| *c != 0)
                .eq(OWNER.encode_utf16())
                && args
                    .iter()
                    .copied()
                    .take_while(|c| *c != 0)
                    .eq(ARG.encode_utf16())
        );
        if !enabled {
            std::fs::remove_file(path)?;
        }
    }
    if enabled {
        link.SetPath(&HSTRING::from(std::env::current_exe()?.as_path()))?;
        link.SetArguments(&HSTRING::from(ARG))?;
        link.SetDescription(&HSTRING::from(OWNER))?;
        file.Save(&name, true)?;
    }
    Ok(())
}
