//! Live snapshots are session-local. Only a visibility commit grants their permissions.
use crate::{
    profile::{Layout, MAX_LAYOUT_BYTES},
    App, Data,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub const FIRST_VERSION: u64 = 1 << 52;

#[derive(Default, Serialize)]
pub struct Preview {
    pub supported: bool,
    pub run: Option<u64>,
    pub returning: bool,
    pub applying: bool,
    pub failed: bool,
    #[serde(skip)]
    pub shown: Option<Layout>,
    #[serde(skip)]
    pub target: Option<Layout>,
    #[serde(skip)]
    pub page: Option<String>,
    #[serde(skip)]
    pub selection: u64,
    #[serde(skip)]
    prepared: Vec<Layout>,
    #[serde(skip)]
    pub restored: Option<u64>,
}

#[derive(Deserialize)]
pub struct Request {
    pub generation: u64,
    session: u64,
    run: Option<u64>,
    layout: Option<Layout>,
    page: Option<String>,
    #[serde(default)]
    selection: u64,
}

impl Preview {
    pub fn reset(&mut self) {
        *self = Self {
            supported: self.supported,
            ..Default::default()
        };
    }

    pub fn accepts(&self, version: u64) -> bool {
        self.target.as_ref().is_some_and(|l| l.version == version)
    }

    pub fn prepare(&mut self, version: u64) -> bool {
        if !self.accepts(version) || self.prepared.iter().any(|l| l.version == version) {
            return false;
        }
        // Bound snapshots crossing WebView callbacks, including during long gestures.
        if self.prepared.len() == 4 {
            self.prepared.remove(0);
        }
        self.prepared.push(self.target.as_ref().unwrap().clone());
        true
    }

    pub fn candidate(&self, version: u64, committed: bool) -> Option<&Layout> {
        if let Some(layout) = self.shown.as_ref() {
            if version <= layout.version {
                return (version == layout.version).then_some(layout);
            }
        }
        self.prepared
            .iter()
            .find(|l| committed && l.version == version)
    }

    pub fn commit(&mut self, version: u64) -> bool {
        let Some(index) = self.prepared.iter().position(|l| l.version == version) else {
            return false;
        };
        self.shown = Some(self.prepared.remove(index));
        self.prepared.retain(|l| l.version > version);
        true
    }

    pub fn publishing(&mut self) {
        if self.run.is_some() {
            self.applying = true;
            self.failed = false;
            self.target = None;
        }
    }

    pub fn finish(&mut self, app: &App, publication: u64) {
        if self.run.is_none() || self.returning {
            return;
        }
        self.returning = true;
        self.target = None;
        self.failed = false;
        app.version.send_replace(publication);
    }
}

pub fn edit(app: &App, data: &mut Data, request: Request) -> Value {
    let session = request.session;
    let requested_run = request.run;
    let accept = || -> Result<Option<u64>, &'static str> {
        let live = &mut data.live;
        if !data.connected
            || !live.supported
            || request.session != *app.session.borrow()
            || !crate::desktop::unlocked()
            || live.returning
            || request.run != live.run
        {
            return Err("Live Preview недоступен. Проверьте подключение панели.");
        }
        let Some(mut layout) = request.layout else {
            live.finish(app, data.layout.version);
            return Ok(None);
        };
        if live.applying || (!data.delivery.confirmed && live.run.is_none()) {
            return Err("Дождитесь применения публикации");
        }
        // Reserve the upper half of JS safe integers for ephemeral versions.
        static NEXT: std::sync::atomic::AtomicU64 =
            std::sync::atomic::AtomicU64::new(FIRST_VERSION);
        layout.version = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        if !layout.valid()
            || serde_json::to_vec(&layout).map_or(true, |b| b.len() > MAX_LAYOUT_BYTES)
            || layout
                .visible_resources()
                .any(|key| !app.resources.join(key).is_file())
            || request.page.as_ref().is_some_and(|id| {
                ![&layout.dashboards.portrait, &layout.dashboards.landscape]
                    .iter()
                    .any(|dashboard| dashboard.pages.iter().any(|p| &p.id == id))
            })
        {
            return Err("Проверьте макет, виджет и ресурсы для Live Preview");
        }
        live.run.get_or_insert(layout.version);
        live.page = request.page;
        live.selection = request.selection;
        live.failed = false;
        let version = layout.version;
        live.target = Some(layout);
        app.version.send_replace(version);
        Ok(live.run)
    };
    match accept() {
        Ok(run) => json!({"type":"preview","run":run}),
        Err(error) => json!({"type":"preview","error":error,"session":session,"run":requested_run}),
    }
}
