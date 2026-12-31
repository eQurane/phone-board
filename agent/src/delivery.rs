//! PC publication and the last confirmed working copy have distinct lifetimes.
use crate::profile::Layout;
use serde::{Deserialize, Serialize};

#[derive(Default, Serialize)]
pub struct Delivery {
    pub saved: Option<u64>,
    pub applied: Option<u64>,
    pub progress: Option<Progress>,
    pub error: Option<Failure>,
    pub retry: u8,
    pub confirmed: bool,
    pub ready: bool,
    // Keep serving the actual permissions even beyond the history limit.
    #[serde(skip)]
    pub previous: Option<Layout>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Progress {
    pub version: u64,
    pub files: u32,
    pub total_files: u32,
    pub bytes: u64,
    pub total_bytes: u64,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Failure {
    Space,
    Storage,
    Checksum,
    Incompatible,
    Network,
}

impl Delivery {
    pub fn begin(&mut self) {
        self.progress = None;
        self.error = None;
        self.retry = 0;
        self.confirmed = false;
        self.ready = false;
    }

    pub fn saved(&mut self, version: u64) {
        self.error = None;
        self.retry = 0;
        self.saved = Some(version);
        self.ready = true;
    }

    pub fn applied(&mut self, version: u64) {
        self.applied = Some(version);
        self.confirmed = true;
        self.previous = None;
    }
}
