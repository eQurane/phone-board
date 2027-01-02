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
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
enum Content {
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
            Self::Widget { widget } => widget.all_resources().collect(),
            Self::Dashboard { dashboard, .. } => dashboard
                .pages
                .iter()
                .flat_map(|p| &p.cards)
                .filter_map(|c| c.widget.as_ref())
                .flat_map(Widget::all_resources)
                .collect(),
        }
    }
    fn valid(&self) -> bool {
        match self {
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
        if Resource::identify(item.name.clone(), &bytes).as_ref() != Some(&item) {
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
        description: "Phone Board".into(),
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

pub(super) async fn check(bytes: Bytes) -> Reply {
    let mut archive = ZipArchive::new(Cursor::new(bytes)).map_err(|_| INVALID)?;
    let json = entry(&mut archive, MANIFEST, 8 * MAX_LAYOUT_BYTES).map_err(|_| INVALID)?;
    let manifest: Manifest = serde_json::from_slice(&json).map_err(|_| INVALID)?;
    if manifest.version != 1 {
        return Err((StatusCode::BAD_REQUEST, "Версия пакета не поддерживается"));
    }
    let mut needed = manifest.data.required();
    if !manifest.data.valid()
        || archive.len() != needed.len() + 1
        || needed.len() != manifest.resources.len()
    {
        return Err(INVALID);
    }
    let mut budget = LIMIT - json.len();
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
        if Resource::identify(resource.name.clone(), &bytes).as_ref() != Some(&resource) {
            return Err(INVALID);
        }
        files.push(File {
            resource,
            bytes: STANDARD.encode(bytes),
        });
    }
    Ok(Json(json!({"data":manifest.data,"files":files})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Import {
    revision: u64,
    widgets: Vec<Widget>,
    files: Vec<File>,
    draft: Option<crate::draft::Draft>,
}

pub(super) async fn import(
    State(app): State<App>,
    headers: HeaderMap,
    Json(change): Json<Import>,
) -> Reply {
    let state = editing(&app, &headers).await?;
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
        if bytes.len() > resources::MAX_BYTES
            || Resource::identify(resource.name.clone(), &bytes).as_ref() != Some(&resource)
            || library.resources.iter().any(|r| r.id == resource.id)
        {
            return Err(INVALID);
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
    // Only create new content-addressed files. A publication can still own a file
    // which has disappeared from the library.
    let mut created = vec![];
    let result = (|| -> anyhow::Result<()> {
        if !writes.is_empty() {
            fs::create_dir_all(&app.resources)?;
        }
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
        tx.commit()?;
        Ok(())
    })();
    if result.is_err() {
        for path in created {
            let _ = fs::remove_file(path);
        }
        return Err(STORAGE);
    }
    Ok(Json(json!({})))
}
