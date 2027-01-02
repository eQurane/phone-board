use super::*;
use anyhow::ensure;
use axum::body::Bytes;
use base64::{engine::general_purpose::STANDARD, Engine};
use profile::widgets::Widget;
use serde::Serialize;
use std::{
    collections::BTreeSet,
    fs,
    io::{Cursor, Read, Write},
};
use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};

pub(super) const LIMIT: usize = 64 * MAX_LAYOUT_BYTES;
const INVALID: Error = (
    StatusCode::BAD_REQUEST,
    "Пакет повреждён или не хватает ресурсов",
);
const LARGE: Error = (StatusCode::PAYLOAD_TOO_LARGE, "Пакет превышает 64 МиБ");
const MANIFEST: &str = "manifest.json";

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub(super) enum Selection {
    Widget { id: String },
    Dashboard { orientation: Orientation },
    Configuration { layout: bool, settings: bool },
}

// Only preferences are portable. Device identities, consent and restore data stay local.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Preferences {
    panel: crate::panel_settings::Settings,
    editor: crate::panel_settings::EditorSettings,
    windows: crate::startup::Settings,
    usb: crate::usb::Settings,
    behavior: crate::behavior::Preferences,
}

impl Preferences {
    fn capture(state: &Data) -> Self {
        Self {
            panel: state.panel_settings.values.clone(),
            editor: state.editor_settings,
            windows: state.windows,
            usb: state.usb_settings,
            behavior: state.behavior.preferences(),
        }
    }
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
enum Content {
    Configuration {
        #[serde(skip_serializing_if = "Option::is_none")]
        layout: Option<Box<Layout>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        settings: Option<Preferences>,
    },
    Widget {
        widget: Widget,
    },
    Dashboard {
        orientation: Orientation,
        dashboard: profile::Dashboard,
    },
}

impl Content {
    fn required(&self) -> BTreeSet<&str> {
        match self {
            Self::Configuration { layout, .. } => {
                layout.iter().flat_map(|l| l.all_resources()).collect()
            }
            Self::Widget { widget } => widget.all_resources().collect(),
            Self::Dashboard { dashboard, .. } => dashboard.all_resources().collect(),
        }
    }

    fn description(&self) -> String {
        match self {
            Self::Configuration { layout, settings } => {
                let parts = match (layout.is_some(), settings.is_some()) {
                    (true, true) => "Макет и настройки",
                    (true, false) => "Макет",
                    _ => "Настройки",
                };
                format!("Конфигурация · {parts}")
            }
            Self::Widget { widget } => format!("Виджет «{}»", widget.name),
            Self::Dashboard {
                orientation,
                dashboard,
            } => {
                let direction = match orientation {
                    Orientation::Portrait => "Вертикальный",
                    Orientation::Landscape => "Горизонтальный",
                };
                let names = dashboard
                    .pages
                    .iter()
                    .map(|p| p.name.as_str())
                    .collect::<Vec<_>>();
                format!("{direction} дашборд · {}", names.join(", "))
            }
        }
    }
    fn valid(&self) -> bool {
        match self {
            Self::Configuration { layout, settings } => {
                (layout.is_some() || settings.is_some())
                    && settings.as_ref().is_none_or(|s| s.panel.valid())
                    && layout.as_ref().is_none_or(|l| {
                        l.valid()
                            && l.orientation == profile::Orientation::Auto
                            && serde_json::to_vec(l).is_ok_and(|v| v.len() <= MAX_LAYOUT_BYTES)
                    })
            }
            Self::Widget { widget } => widget.valid(None),
            Self::Dashboard { dashboard, .. } => dashboard.valid(),
        }
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    version: u32,
    description: String,
    data: Content,
    resources: Vec<Resource>,
}

pub(super) async fn export(
    State(app): State<App>,
    headers: HeaderMap,
    Json(selection): Json<Selection>,
) -> Result<Vec<u8>, Error> {
    let state = editing(&app, &headers).await?;
    let library = Library::read(&state.db).map_err(|_| STORAGE)?;
    let data = match selection {
        Selection::Configuration { layout, settings } => {
            if !layout && !settings {
                return Err(INVALID);
            }
            Content::Configuration {
                layout: layout.then(|| Box::new(state.layout.clone())),
                settings: settings.then(|| Preferences::capture(&state)),
            }
        }
        Selection::Widget { id } => Content::Widget {
            widget: library
                .widgets
                .into_iter()
                .find(|w| w.id == id)
                .ok_or(STALE)?,
        },
        Selection::Dashboard { orientation } => Content::Dashboard {
            orientation,
            dashboard: match orientation {
                Orientation::Portrait => state.layout.dashboards.portrait.clone(),
                Orientation::Landscape => state.layout.dashboards.landscape.clone(),
            },
        },
    };
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    let mut resources = vec![];
    let mut budget = LIMIT;
    for id in data.required() {
        resources::mime(id).ok_or(INVALID)?;
        let item = library
            .resources
            .iter()
            .find(|r| r.id == id)
            .cloned()
            .unwrap_or_else(|| Resource {
                id: id.into(),
                name: id.into(),
            });
        let bytes = fs::read(app.resources.join(id)).map_err(|_| MISSING)?;
        if !item.matches_bytes(&bytes) {
            return Err(INVALID);
        }
        zip.start_file(format!("resources/{id}"), options)
            .map_err(|_| STORAGE)?;
        zip.write_all(&bytes).map_err(|_| STORAGE)?;
        budget = budget.checked_sub(bytes.len()).ok_or(LARGE)?;
        resources.push(item);
    }
    let manifest = Manifest {
        version: 1,
        description: data.description(),
        data,
        resources,
    };
    zip.start_file(MANIFEST, options).map_err(|_| STORAGE)?;
    serde_json::to_writer(&mut zip, &manifest).map_err(|_| STORAGE)?;
    let bytes = zip.finish().map_err(|_| STORAGE)?.into_inner();
    if bytes.len() > LIMIT {
        return Err(LARGE);
    }
    Ok(bytes)
}

fn entry(zip: &mut ZipArchive<Cursor<Bytes>>, name: &str, limit: usize) -> anyhow::Result<Vec<u8>> {
    let file = zip.by_name(name)?;
    let size = file.size();
    ensure!(size <= limit as u64);
    let mut bytes = vec![];
    file.take(size + 1).read_to_end(&mut bytes)?;
    ensure!(bytes.len() as u64 == size);
    Ok(bytes)
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct File {
    resource: Resource,
    bytes: String,
}

// The reader indexes entries by name, collapsing duplicates. Compare the
// original ZIP32 directory count with the number of unique names.
fn open_archive(bytes: Bytes) -> Result<ZipArchive<Cursor<Bytes>>, Error> {
    let archive = ZipArchive::new(Cursor::new(bytes.clone())).map_err(|_| INVALID)?;
    let end = bytes
        .len()
        .checked_sub(22 + archive.comment().len())
        .ok_or(INVALID)?;
    let footer = &bytes[end..];
    let count = u16::from_le_bytes([footer[10], footer[11]]);
    if !footer.starts_with(b"PK\x05\x06")
        || count as usize != archive.len()
        || count == u16::MAX
        || archive.offset() != 0
    {
        return Err(INVALID);
    }
    Ok(archive)
}

const DAMAGED: Error = (
    StatusCode::CONFLICT,
    "Ресурс в профиле повреждён или отсутствует. Проверьте библиотеку ресурсов.",
);

fn check_local(path: &std::path::Path, bytes: &[u8]) -> Result<(), Error> {
    if fs::read(path).map_err(|_| DAMAGED)? != bytes {
        return Err(DAMAGED);
    }
    Ok(())
}

pub(super) async fn check(State(app): State<App>, bytes: Bytes) -> Reply {
    let mut archive = open_archive(bytes)?;
    let json = entry(&mut archive, MANIFEST, 8 * MAX_LAYOUT_BYTES).map_err(|_| INVALID)?;
    let manifest: Manifest = serde_json::from_slice(&json).map_err(|_| INVALID)?;
    if manifest.version != 1 {
        return Err((StatusCode::BAD_REQUEST, "Версия пакета не поддерживается"));
    }
    let mut needed = manifest.data.required();
    if manifest.description.trim().is_empty()
        || !manifest.data.valid()
        || archive.len() != needed.len() + 1
        || needed.len() != manifest.resources.len()
    {
        return Err(INVALID);
    }
    let mut budget = LIMIT - json.len();
    let known: BTreeSet<_> = Library::read(&app.data.lock().await.db)
        .map_err(|_| STORAGE)?
        .resources
        .into_iter()
        .map(|r| r.id)
        .collect();
    let mut layout_error = None;
    let mut files = vec![];
    for resource in manifest.resources {
        if !needed.remove(resource.id.as_str()) {
            return Err(INVALID);
        }
        let bytes = entry(
            &mut archive,
            &format!("resources/{}", resource.id),
            budget.min(resources::MAX_BYTES),
        )
        .map_err(|_| INVALID)?;
        budget -= bytes.len();
        if !resource.matches_bytes(&bytes) {
            return Err(INVALID);
        }
        let path = app.resources.join(&resource.id);
        if (known.contains(&resource.id) || path.exists()) && check_local(&path, &bytes).is_err() {
            // A local conflict cannot invalidate the settings in a valid archive.
            if !matches!(
                manifest.data,
                Content::Configuration {
                    settings: Some(_),
                    ..
                }
            ) {
                return Err(DAMAGED);
            }
            layout_error = Some(DAMAGED.1);
        }
        files.push(File {
            resource,
            bytes: STANDARD.encode(bytes),
        });
    }
    Ok(Json(
        json!({"data":manifest.data,"files":files,"layoutError":layout_error}),
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Import {
    revision: u64,
    widgets: Vec<Widget>,
    files: Vec<File>,
    draft: Option<crate::draft::Draft>,
    settings: Option<Preferences>,
    #[serde(default)]
    confirm_autostart: bool,
}

pub(super) async fn import(
    State(app): State<App>,
    headers: HeaderMap,
    Json(change): Json<Import>,
) -> Reply {
    let mut state = editing(&app, &headers).await?;
    let mut library = Library::read(&state.db).map_err(|_| STORAGE)?;
    if library.revision != change.revision {
        return Err(STALE);
    }
    if let Some(draft) = &change.draft {
        if draft.layout.version != state.layout.version
            || !draft.layout.valid()
            || serde_json::to_vec(&draft.layout)
                .map_err(|_| INVALID)?
                .len()
                > MAX_LAYOUT_BYTES
        {
            return Err(INVALID);
        }
    }
    let mut writes = vec![];
    for file in change.files {
        let bytes = STANDARD.decode(file.bytes).map_err(|_| INVALID)?;
        let resource = file.resource;
        if !resource.matches_bytes(&bytes) {
            return Err(INVALID);
        }
        if library.resources.iter().any(|r| r.id == resource.id) {
            check_local(&app.resources.join(&resource.id), &bytes)?;
            continue;
        }
        writes.push((app.resources.join(&resource.id), bytes));
        library.resources.push(resource);
    }
    let changed = !change.widgets.is_empty() || !writes.is_empty();
    library.widgets.extend(change.widgets);
    if !library.valid()
        || serde_json::to_vec(&library).map_err(|_| INVALID)?.len() > 8 * MAX_LAYOUT_BYTES
    {
        return Err(INVALID);
    }
    let settings = if let Some(mut prefs) = change.settings {
        if !prefs.panel.valid() {
            return Err(INVALID);
        }
        if !change.confirm_autostart && !state.windows.autostart {
            prefs.windows.autostart = false;
        }
        // No Android commands. Changes require confirmation in the current session.
        let behavior = state.behavior.with_preferences(prefs.behavior);
        let panel = state.panel_settings.updated(prefs.panel.clone());
        Some((prefs, panel, behavior))
    } else {
        None
    };
    let mut shortcut_changed = false;
    let mut failure = STORAGE;
    let mut created = vec![];
    let result = (|| -> anyhow::Result<()> {
        if !writes.is_empty() {
            fs::create_dir_all(&app.resources)?;
        }
        // A publication may still own a file removed from the library.
        for (path, bytes) in writes {
            if path.exists() {
                ensure!(fs::read(&path)? == bytes);
                continue;
            }
            let mut file = fs::File::create_new(&path)?;
            created.push(path);
            file.write_all(&bytes)?;
        }
        let tx = state.db.unchecked_transaction()?;
        if changed {
            ensure!(library.save(&tx)?);
        }
        if let Some(draft) = change.draft {
            ensure!(draft
                .layout
                .all_resources()
                .all(|id| app.resources.join(id).is_file()));
            crate::draft::save(&tx, draft)?;
        }
        if let Some((prefs, screen, behavior)) = &settings {
            screen.save(&tx)?;
            prefs.editor.save(&tx)?;
            prefs.usb.save(&tx)?;
            prefs.windows.save(&tx)?;
            behavior.save(&tx)?;
            if prefs.windows.autostart != state.windows.autostart {
                if let Err(error) = update_shortcut(&app, prefs.windows.autostart) {
                    failure = error;
                    anyhow::bail!("shortcut");
                }
                shortcut_changed = true;
            }
        }
        tx.commit()?;
        Ok(())
    })();
    if result.is_err() {
        for path in created {
            let _ = fs::remove_file(path);
        }
        if shortcut_changed {
            update_shortcut(&app, state.windows.autostart)?;
        }
        return Err(failure);
    }
    if let Some((prefs, screen, behavior)) = settings {
        state.panel_settings = screen;
        state.editor_settings = prefs.editor;
        state.usb_settings = prefs.usb;
        state.windows = prefs.windows;
        state.behavior = behavior;
        state.settings_changed.send_replace(());
    }
    Ok(Json(json!({})))
}
