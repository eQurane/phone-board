use super::*;
use std::{
    fs, io,
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf},
};

#[derive(Default, serde::Serialize)]
struct Report {
    #[serde(skip)]
    dirs: Vec<(PathBuf, Category)>,
    #[serde(skip)]
    manifest: Option<PathBuf>,
    #[serde(skip)]
    incomplete_tools: bool,
    files: Vec<Entry>,
    errors: Vec<String>,
}

#[derive(serde::Serialize)]
struct Entry {
    category: Category,
    path: PathBuf,
    bytes: u64,
}

#[derive(Clone, Copy, PartialEq, Eq, serde::Serialize)]
enum Category {
    Temp,
    Profile,
    Resources,
    Tools,
    Other,
    Link,
}
use Category::{Link, Other, Profile, Resources, Temp, Tools};

fn temporary(name: &str, prefix: &str, suffix: &str) -> bool {
    name.strip_prefix(prefix)
        .and_then(|s| s.strip_suffix(suffix))
        .is_some_and(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
}

impl Report {
    fn error(&mut self, path: &Path, reason: impl std::fmt::Display) {
        self.errors.push(format!("{} — {reason}", path.display()));
    }

    fn scan(&mut self, root: &Path, path: &Path, category: Category) {
        let before = self.errors.len();
        if let Err(e) = self.visit(root, path, category) {
            if e.kind() != io::ErrorKind::NotFound {
                self.error(path, e);
            }
        }
        if category == Tools && self.errors.len() != before {
            self.incomplete_tools = true;
        }
    }

    fn visit(&mut self, root: &Path, path: &Path, category: Category) -> io::Result<()> {
        let meta = path.symlink_metadata()?;
        const REPARSE_POINT: u32 = 0x400;
        if meta.file_attributes() & REPARSE_POINT != 0 {
            self.error(path, "Ссылка или точка повторной обработки пропущена");
            return Ok(());
        }
        if meta.is_file() {
            let category = if path
                .extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("phoneboard"))
                || std::env::current_exe().is_ok_and(|exe| exe == path)
            {
                Other
            } else {
                category
            };
            self.files.push(Entry {
                category,
                path: path.into(),
                bytes: meta.len(),
            });
            return Ok(());
        }
        for child in fs::read_dir(path)? {
            let child = match child {
                Ok(v) => v,
                Err(e) => {
                    self.error(path, e);
                    continue;
                }
            };
            let name = child.file_name();
            let name = name.to_str().unwrap_or("");
            let dir = match child.file_type() {
                Ok(t) => t.is_dir(),
                Err(e) => {
                    self.error(&child.path(), e);
                    continue;
                }
            };
            let kind = if path == root {
                match (name, dir) {
                    ("Phone Board.lnk", false) => continue,
                    (
                        "profile.db" | "profile.db-journal" | "profile.db-shm" | "profile.db-wal",
                        false,
                    ) => Profile,
                    ("resources", true) => Resources,
                    ("platform-tools", true) => Tools,
                    (_, false) if temporary(name, "install-", ".apk") => Temp,
                    (_, true) if temporary(name, "platform-tools-", ".tmp") => Temp,
                    _ => Other,
                }
            } else if category == Resources {
                if name == "upload.tmp" && !dir {
                    Temp
                } else if !dir && resources::mime(name).is_some() {
                    Resources
                } else {
                    Other
                }
            } else {
                category
            };
            if kind != Other || !dir {
                self.scan(root, &child.path(), kind);
            }
        }
        if path != root {
            self.dirs.push((path.into(), category));
        }
        Ok(())
    }

    fn read(app: &App, erase: bool) -> Self {
        let mut result = Self::default();
        let root = app.resources.parent().unwrap();
        result.scan(root, root, Other);
        result.identify_tools(root, erase);
        match crate::startup::shortcut_path(app.test_dir.as_deref()) {
            Ok(path) => result.scan(root, &path, Link),
            Err(e) => result.errors.push(format!("Автозагрузка Windows — {e}")),
        }
        result
    }

    // Only match names against files found below the profile. Never use a
    // manifest entry as a deletion path.
    fn identify_tools(&mut self, root: &Path, erase: bool) {
        let folder = root.join("platform-tools");
        let list = folder.join(crate::usb::TOOLS_LIST);
        let has_list = self
            .files
            .iter()
            .any(|f| f.path == list && f.category == Tools);
        let owned = has_list
            .then(|| fs::File::open(&list).ok())
            .flatten()
            .and_then(|file| {
                serde_json::from_reader::<_, std::collections::BTreeMap<PathBuf, String>>(file).ok()
            });
        let Some(names) = owned else {
            if has_list {
                self.error(
                    &list,
                    "Не удалось прочитать список файлов ADB. Инструменты сохранены",
                );
            } else if erase && self.files.iter().any(|f| f.category == Tools) {
                self.error(&folder,"Нет списка файлов агента. Проверьте происхождение ADB и при необходимости удалите его вручную");
            }
            for entry in self.files.iter_mut().filter(|f| f.category == Tools) {
                entry.category = Other;
            }
            return;
        };
        self.dirs.retain(|(dir, kind)| {
            *kind != Tools
                || names
                    .keys()
                    .any(|name| name.starts_with(dir.strip_prefix(&folder).unwrap()))
        });
        for entry in self
            .files
            .iter_mut()
            .filter(|f| f.category == Tools && f.path != list)
        {
            let Some(expected) = names.get(entry.path.strip_prefix(&folder).unwrap()) else {
                entry.category = Other;
                continue;
            };
            if erase {
                let reason = match crate::usb::tool_checksum(&entry.path) {
                    Ok(actual) if actual == *expected => continue,
                    Ok(_) => "файл изменён после загрузки".to_owned(),
                    Err(e) => e.to_string(),
                };
                self.errors.push(format!(
                    "{} — {reason}. Комплект ADB сохранён",
                    entry.path.display()
                ));
                self.incomplete_tools = true;
            }
        }
        if !self.incomplete_tools {
            self.manifest = Some(list);
        }
    }

    fn remove(&mut self, path: &Path) -> bool {
        match fs::remove_file(path) {
            Ok(()) => true,
            Err(e) if e.kind() == io::ErrorKind::NotFound => true,
            Err(e) => {
                self.error(path, e);
                false
            }
        }
    }

    fn clean(&mut self, root: &Path, erase: bool) {
        // If Windows refuses to release SQLite, keep its journal and assets together.
        let db = root.join("profile.db");
        let removed = erase
            && self
                .files
                .iter()
                .any(|f| f.path == db && f.category == Profile)
            && self.remove(&db);
        let mut tools_ok = self.manifest.is_some();
        for entry in std::mem::take(&mut self.files) {
            let path = entry.path;
            match entry.category {
                Temp => {
                    self.remove(&path);
                }
                Profile | Resources if removed && path != db => {
                    self.remove(&path);
                }
                Tools
                    if erase
                        && self.manifest.is_some()
                        && Some(&path) != self.manifest.as_ref() =>
                {
                    tools_ok &= self.remove(&path);
                }
                _ => {}
            }
        }
        if erase && tools_ok {
            if let Some(path) = self.manifest.take() {
                self.remove(&path);
            }
        }
        for (path, kind) in std::mem::take(&mut self.dirs) {
            if kind == Temp
                || (kind == Resources && removed)
                || (kind == Tools && erase && self.manifest.is_none() && tools_ok)
            {
                if let Err(e) = fs::remove_dir(&path) {
                    if e.kind() != io::ErrorKind::DirectoryNotEmpty {
                        self.error(&path, e);
                    }
                }
            }
        }
    }
    fn refresh(self, app: &App) -> Reply {
        let mut current = Self::read(app, false);
        current.errors.extend(self.errors);
        current.errors.sort();
        current.errors.dedup();
        Ok(Json(json!(current)))
    }
}

pub(super) async fn inspect(State(app): State<App>) -> Json<Value> {
    Json(json!(Report::read(&app, false)))
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub(super) enum Action {
    Open,
    Clear,
    Reset,
    Erase { confirmed: bool },
}

fn defaults(s: &mut Data) -> anyhow::Result<()> {
    let tx = s.db.transaction()?;
    tx.execute(
        "DELETE FROM kv WHERE name IN ('editorSettings','windows','usb')",
        [],
    )?;
    let editor = crate::panel_settings::EditorSettings::load(&tx)?;
    let windows = crate::startup::Settings::load(&tx)?;
    let usb = crate::usb::Settings::load(&tx)?;
    let mut panel = s.panel_settings.updated(Default::default());
    panel.published_rotation = None;
    panel.save(&tx)?;
    let behavior = crate::behavior::Behavior {
        pin: false,
        home: false,
        power: false,
        review: false,
        error: None,
        ..s.behavior.clone()
    };
    behavior.save(&tx)?;
    tx.commit()?;
    s.editor_settings = editor;
    s.windows = windows;
    s.usb_settings = usb;
    s.panel_settings = panel;
    s.behavior = behavior;
    s.settings_changed.send_replace(());
    Ok(())
}

fn remove_shortcut(app: &App, report: &mut Report) {
    if let Err((_, reason)) = update_shortcut(app, false) {
        if let Ok(path) = crate::startup::shortcut_path(app.test_dir.as_deref()) {
            report.error(&path, reason);
        } else {
            report.errors.push(reason.into());
        }
    }
}

pub(super) async fn apply(State(app): State<App>, Json(action): Json<Action>) -> Reply {
    let root = app.resources.parent().unwrap();
    if matches!(action, Action::Open) {
        if app.headless {
            return Err(FORBIDDEN);
        }
        std::process::Command::new("explorer.exe")
            .arg(root)
            .spawn()
            .map_err(|_| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Не удалось открыть папку данных.",
                )
            })?;
        return Ok(Json(json!({})));
    }
    if matches!(action, Action::Reset) {
        let mut s = app.data.lock().await;
        defaults(&mut s).map_err(|_| STORAGE)?;
        let restore = s.behavior.commands.is_some()
            && s.behavior.device().is_some_and(|d| !d.original.is_empty());
        let session = *app.session.borrow();
        drop(s);
        let mut report = Report::default();
        remove_shortcut(&app, &mut report);
        if restore {
            use crate::usb::power;
            if let Err(e) = power::update(&app, session, power::Action::Restore).await {
                report.errors.push(e.into());
            }
        }
        return report.refresh(&app);
    }
    if matches!(action, Action::Erase { confirmed: false }) {
        return Err(FORBIDDEN);
    }
    let erase = matches!(action, Action::Erase { confirmed: true });
    let _usb = app
        .usb
        .as_ref()
        .map(|u| u.try_lock_idle())
        .transpose()
        .map_err(|e| (StatusCode::CONFLICT, e))?;
    let memory = if erase {
        let memory = rusqlite::Connection::open_in_memory().map_err(|_| STORAGE)?;
        app.stop_usb.send_replace(true);
        app.stop_usb.closed().await;
        Some(memory)
    } else {
        None
    };
    let mut data = app.data.lock().await;
    if *app.erased.borrow() {
        return Err(FORBIDDEN);
    }
    if let Some(memory) = memory {
        // Drop the last profile connection before Windows tries to unlink the database.
        data.db = memory;
        data.paired = None;
        app.session.send_modify(|n| *n += 1);
        app.erased.send_replace(true);
    }
    let mut report = Report::read(&app, erase);
    if erase {
        remove_shortcut(&app, &mut report);
    }
    report.clean(root, erase);
    report.refresh(&app)
}
