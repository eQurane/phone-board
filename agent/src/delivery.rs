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
    // A WebView commit may already be crossing the next publication on WSS.
    #[serde(skip)]
    switching: Option<Layout>,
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
    Resource,
    Incompatible,
    Network,
}

impl Delivery {
    pub fn new_session(&mut self) {
        self.previous = None;
        self.switching = None;
        self.begin();
    }

    pub fn publish(&mut self, old: Layout) {
        if self.confirmed {
            self.previous = Some(old);
        } else if self.ready {
            self.switching = Some(old);
        }
        self.begin();
    }

    pub fn in_flight(&self, version: u64) -> Option<&Layout> {
        self.switching.as_ref().filter(|l| l.version == version)
    }

    pub fn commit_in_flight(&mut self) {
        if let Some(layout) = self.switching.take() {
            self.applied = Some(layout.version);
            self.previous = Some(layout);
        }
    }

    pub fn progress(&mut self, progress: Progress) {
        if !self.ready
            && progress.files <= progress.total_files
            && progress.bytes <= progress.total_bytes
        {
            self.begin();
            self.progress = Some(progress);
        }
    }

    pub fn fail(&mut self, reason: Failure, retry: u8) {
        // A verified staged file can still fail its final atomic rename.
        let promotion = matches!(reason, Failure::Storage | Failure::Space);
        if !self.confirmed && (!self.ready || promotion) && retry <= 30 {
            self.ready = false;
            self.error = Some(reason);
            self.retry = retry;
        }
    }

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
        self.switching = None;
        self.previous = None;
    }
}
