use super::{widgets::Library, Dashboard, Layout};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{fs, io, path::Path};

pub const MAX_BYTES: usize = 16 * 1024 * 1024;

impl Dashboard {
    pub fn all_resources(&self) -> impl Iterator<Item = &str> {
        self.pages
            .iter()
            .flat_map(|page| &page.cards)
            .filter_map(|card| card.widget.as_ref())
            .flat_map(|widget| widget.all_resources())
    }
}

impl Layout {
    pub fn all_resources(&self) -> impl Iterator<Item = &str> {
        self.dashboards()
            .into_iter()
            .flat_map(Dashboard::all_resources)
    }

    pub fn visible_resources(&self) -> impl Iterator<Item = &str> {
        self.all_cards()
            .filter_map(|card| card.widget.as_ref())
            .flat_map(|widget| widget.visible_resources())
    }
}

#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Resource {
    pub id: String,
    pub name: String,
}

impl Resource {
    pub fn matches_bytes(&self, bytes: &[u8]) -> bool {
        bytes.len() <= MAX_BYTES && Self::identify(self.name.clone(), bytes).as_ref() == Some(self)
    }

    pub fn identify(name: String, bytes: &[u8]) -> Option<Self> {
        if name.len() > 1024 || name.contains(['/', '\\']) || name.chars().any(char::is_control) {
            return None;
        }
        let suffix = name.rsplit_once('.')?.1.to_ascii_lowercase();
        let ext = match suffix.as_str() {
            "png" if bytes.starts_with(b"\x89PNG\r\n\x1a\n") => "png",
            "jpeg" | "jpg" if bytes.starts_with(b"\xff\xd8\xff") => "jpg",
            "webp" if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") => "webp",
            "ttf" if bytes.starts_with(b"\0\x01\0\0") || bytes.starts_with(b"true") => "ttf",
            "otf" if bytes.starts_with(b"OTTO") => "otf",
            "svg" if std::str::from_utf8(bytes).ok()?.contains("<svg") => "svg",
            _ => return None,
        };
        Some(Self {
            id: format!("{}.{ext}", hex::encode(Sha256::digest(bytes))),
            name,
        })
    }
}

pub fn mime(id: &str) -> Option<&'static str> {
    let (hash, ext) = id.split_once('.')?;
    if hash.len() != 64
        || !hash
            .bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
    {
        return None;
    }
    Some(match ext {
        "png" => "image/png",
        "jpg" => "image/jpeg",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        _ => return None,
    })
}

pub fn store(folder: &Path, id: &str, bytes: &[u8]) -> io::Result<()> {
    fs::create_dir_all(folder)?;
    let path = folder.join(id);
    if fs::read(&path).is_ok_and(|old| old == bytes) {
        return Ok(());
    }
    let staging = folder.join("upload.tmp");
    fs::write(&staging, bytes)?;
    fs::rename(staging, path)
}

// Run after the SQLite commit, while edits are still serialized. A failed cleanup
// can leave an extra file behind. Retry at startup without risking a saved snapshot.
pub fn collect(db: &Connection, folder: &Path) -> anyhow::Result<()> {
    if !folder.is_dir() {
        return Ok(());
    }
    let mut candidates = std::collections::HashSet::new();
    for entry in fs::read_dir(folder)? {
        let name = entry?.file_name();
        if let Some(key) = name.to_str().filter(|s| mime(s).is_some()) {
            candidates.insert(key.to_owned());
        }
    }
    for item in Library::read(db)?.resources {
        candidates.remove(&item.id);
    }
    if let Some(saved) = crate::draft::read(db)? {
        for key in saved.resources() {
            candidates.remove(key);
        }
    }
    if candidates.is_empty() {
        return Ok(());
    }
    let mut query = db.prepare("SELECT layout FROM publications ORDER BY version DESC")?;
    let mut rows = query.query([])?;
    while let Some(row) = rows.next()? {
        let snapshot = Layout::from_storage(row.get_ref(0)?.as_str()?)?;
        for key in snapshot.all_resources() {
            candidates.remove(key);
        }
        if candidates.is_empty() {
            return Ok(());
        }
    }
    for key in candidates {
        fs::remove_file(folder.join(key))?;
    }
    Ok(())
}
