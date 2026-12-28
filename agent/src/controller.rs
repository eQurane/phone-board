//! WSS commands are valid for one connection and one published layout only.
use crate::{media::Media, profile::Layout, App};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    sync::mpsc::{Receiver, SyncSender},
    time::{Duration, Instant},
};
use tokio::sync::{mpsc, watch};

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
pub enum Input {
    #[serde(rename = "discordCommand")]
    Discord {
        id: u64,
        version: u64,
        card: String,
        revision: u64,
        action: String,
        target: String,
        value: u16,
    },
    Command {
        id: u64,
        version: u64,
        action: String,
        target: String,
        value: Option<u64>,
    },
    Spectrum {
        visible: bool,
    },
    Visibility {
        version: u64,
        visible: bool,
        cards: Vec<String>,
    },
    Screen {
        screen: crate::panel_screen::PanelScreen,
    },
}

pub struct Request {
    pub session: u64,
    pub received: Instant,
    pub input: Input,
    pub reply: mpsc::Sender<(u64, bool)>,
}

pub struct Controller {
    pub commands: SyncSender<Request>,
    pub state: watch::Sender<Option<Value>>,
}

fn permitted(layout: &Layout, action: &str, target: &str, value: Option<u64>) -> bool {
    if !(1..=80).contains(&target.len()) || !target.bytes().all(|b| b.is_ascii_graphic()) {
        return false;
    }
    match (action, value) {
        ("volume", Some(0..=100)) | ("mute", Some(0..=1)) => layout.has("media.mixer"),
        ("play" | "pause" | "next" | "previous", None)
        | ("seek", Some(0..=922_337_203_685_477)) => layout.has("media.player"),
        _ => false,
    }
}

impl Input {
    fn allowed_for(&self, layout: &Layout) -> bool {
        matches!(self, Self::Command{version,action,target,value,..}
            if *version==layout.version && permitted(layout,action,target,*value))
    }
}

impl Controller {
    pub fn new() -> (Self, Receiver<Request>) {
        let (commands, rx) = std::sync::mpsc::sync_channel(2);
        (
            Self {
                commands,
                state: watch::channel(None).0,
            },
            rx,
        )
    }
}

// The only thread allowed to own media session handles. Slow players never
// hold the layout mutex or block USB heartbeats, sensors or WASAPI.
pub fn run(app: App, rx: Receiver<Request>, quit: watch::Receiver<bool>) {
    let mut provider = None;
    let mut next = Instant::now();
    while !*quit.borrow() {
        if let Ok(req) = rx.recv_timeout(next.saturating_duration_since(Instant::now())) {
            let allowed = {
                let s = app.data.blocking_lock();
                s.streaming()
                    && s.panel_protocol.is_some_and(|v| v >= 3)
                    && *app.session.borrow() == req.session
                    && req.input.allowed_for(&s.layout)
            };
            let Input::Command {
                id,
                action,
                target,
                value,
                ..
            } = req.input
            else {
                continue;
            };
            let accepted = allowed
                && !req.reply.is_closed()
                && req.received.elapsed() < Duration::from_millis(900)
                && provider
                    .as_mut()
                    .is_some_and(|p: &mut Media| p.execute(&action, &target, value));
            let _ = req.reply.try_send((id, accepted));
            if !accepted && Instant::now() < next {
                continue;
            }
        }
        if *quit.borrow() {
            break;
        }
        let (version, player, mixer, spectrum) = {
            let s = app.data.blocking_lock();
            let active = s.active();
            (
                s.layout.version,
                active && s.layout.has("media.player"),
                active && s.layout.has("media.mixer"),
                active && s.layout.has("media.spectrum"),
            )
        };
        let snapshot = if player || mixer {
            Some(
                provider
                    .get_or_insert_with(Media::new)
                    .snapshot(player, mixer),
            )
        } else {
            provider = None;
            spectrum.then(|| json!({"player":null,"mixer":null}))
        };
        let state = app.data.blocking_lock();
        if state.layout.version == version {
            app.controller.state.send_if_modified(|prior| {
                if *prior == snapshot {
                    return false;
                }
                *prior = snapshot;
                true
            });
        }
        next = Instant::now() + Duration::from_millis(600);
    }
}

#[test]
fn a_tap_belongs_to_the_layout_the_phone_displayed() {
    let mut layout = Layout::default();
    layout.dashboards.portrait.pages[0].cards[0].metric = "media.mixer".into();
    let input: Input = serde_json::from_str(
        r#"{"type":"command","version":1,"id":12,"action":"mute","target":"session","value":1}"#,
    )
    .unwrap();
    assert!(input.allowed_for(&layout));
    layout.version += 1;
    assert!(!input.allowed_for(&layout));
    assert!(serde_json::from_str::<Input>(
        r#"{"type":"command","id":12,"action":"mute","target":"session","value":1}"#
    )
    .is_err());
}

#[test]
fn restricts_commands_to_published_controls() {
    let mut layout = Layout::default();
    assert!(!permitted(&layout, "play", "one", None));
    layout.dashboards.portrait.pages[0].cards[0].metric = "media.player".into();
    assert!(permitted(&layout, "seek", "one", Some(10)));
    assert!(!permitted(&layout, "volume", "one", Some(20)));
    assert!(!permitted(&layout, "play", "one", Some(1)));
    layout.dashboards.portrait.pages[0].cards[1].metric = "media.mixer".into();
    assert!(permitted(&layout, "volume", "one", Some(100)));
    layout.dashboards.landscape.pages[0].cards =
        vec![layout.dashboards.portrait.pages[0].cards.remove(1)];
    assert!(permitted(&layout, "volume", "one", Some(100)));
    assert!(!permitted(&layout, "volume", "one", Some(101)));
    assert!(!permitted(&layout, "mute", "one", Some(2)));
    assert!(!permitted(&layout, "next", "", None));
    assert!(!permitted(&layout, "unknown", "one", None));
}
