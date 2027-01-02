//! WSS commands are valid for one connection and one published layout only.
use crate::{
    media::{Media, Sources},
    profile::Layout,
    App,
};
use serde::Deserialize;
use serde_json::Value;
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
        button: Option<String>,
        id: u64,
        version: u64,
        card: String,
        revision: u64,
        action: String,
        target: String,
        value: u16,
    },
    Command {
        card: Option<String>,
        button: Option<String>,
        id: u64,
        version: u64,
        action: String,
        target: String,
        value: Option<u64>,
    },
    Progress(crate::delivery::Progress),
    Failed {
        version: u64,
        reason: crate::delivery::Failure,
        retry: u8,
    },
    #[serde(rename = "endPreview")]
    EndPreview {
        version: u64,
    },
    Saved {
        version: u64,
    },
    Resume {
        version: u64,
        sha256: String,
    },
    Visibility {
        #[serde(default)]
        committed: bool,
        version: u64,
        visible: bool,
        cards: Vec<String>,
    },
    #[serde(rename = "panelSettingsResult")]
    PanelSettingsResult {
        revision: u64,
        error: Option<String>,
    },
    Behavior {
        device: String,
        model: Option<String>,
        pinned: bool,
        home: bool,
        error: Option<String>,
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

fn permitted(metric: &str, action: &str, value: Option<u64>) -> bool {
    match (action, value) {
        ("volume", Some(0..=100)) | ("mute", Some(0..=1)) => metric == "media.mixer",
        ("play" | "pause" | "next" | "previous", None)
        | ("seek", Some(0..=922_337_203_685_477)) => metric == "media.player",
        _ => false,
    }
}

#[derive(Debug, PartialEq)]
enum Authorized {
    Ready(Option<u64>),
    Player { toggle: bool },
    Mixer { app: Option<String>, step: u8 },
}

impl Input {
    // Only the published layer supplies the step. Never accept an absolute volume from a widget.
    fn authorize(
        &self,
        layout: &Layout,
        visible: &std::collections::BTreeSet<String>,
        state: Option<&Value>,
    ) -> Option<Authorized> {
        let Self::Command {
            version,
            card: Some(id),
            button,
            action,
            target,
            value,
            ..
        } = self
        else {
            return None;
        };
        if *version != layout.version
            || !visible.contains(id)
            || !(1..=80).contains(&target.len())
            || !target.bytes().all(|b| b.is_ascii_graphic())
        {
            return None;
        }
        let card = layout.all_cards().find(|card| card.id == *id)?;
        let Some(button) = button else {
            return permitted(&card.metric, action, *value).then_some(Authorized::Ready(*value));
        };
        let layer = card.widget.as_ref()?.button(button)?;
        let assigned = layer.action.as_deref()?;
        if value.is_some() {
            return None;
        }
        let state = state?;
        if layer.mixer() {
            let mixer = &state["mixer"];
            let channel = match &layer.app {
                None => &mixer["master"],
                Some(name) => {
                    let mut matches = mixer["apps"].as_array()?.iter().filter(|app| {
                        app["label"].as_str().is_some_and(|s| {
                            s.to_lowercase() == name.to_lowercase() && app["ambiguous"] != true
                        })
                    });
                    let channel = matches.next()?;
                    if matches.next().is_some() {
                        return None;
                    }
                    channel
                }
            };
            return (assigned == action && channel["id"] == *target).then(|| Authorized::Mixer {
                app: layer.app.clone(),
                step: layer.step.unwrap_or(5),
            });
        }
        let player = &state["player"];
        let expected = match assigned {
            "play" | "pause" => assigned,
            "nextTrack" => "next",
            "previousTrack" => "previous",
            "playPause" => {
                if player["playbackKnown"] == false {
                    return None;
                }
                if player["playing"].as_bool()? {
                    "pause"
                } else {
                    "play"
                }
            }
            _ => return None,
        };
        (action == expected
            && player["id"] == *target
            && player["controls"].as_array()?.iter().any(|v| v == action))
        .then_some(Authorized::Player {
            toggle: assigned == "playPause",
        })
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

#[derive(Default)]
struct Needs {
    sources: Sources,
    title: bool,
    artist: bool,
    all_apps: bool,
    apps: std::collections::HashSet<String>,
}

fn visible_media(data: &crate::Data) -> Needs {
    let mut needs = Needs::default();
    if let Some(view) = data.viewport.as_ref().filter(|v| v.visible) {
        for card in data
            .panel_layout()
            .all_cards()
            .filter(|card| view.cards.contains(&card.id))
        {
            if card.metric == "media.player" {
                needs.sources.player = true;
                needs.title = true;
                needs.artist = true;
            }
            if card.metric == "media.mixer" {
                needs.sources.mixer = true;
                needs.all_apps = true;
            }
            if let Some(widget) = &card.widget {
                for layer in widget.visible_layers() {
                    needs.sources.player |= layer.player();
                    needs.sources.mixer |= layer.mixer();
                    needs.sources.cover |= layer.kind() == "cover";
                    needs.title |= layer.kind() == "track";
                    needs.artist |= layer.kind() == "artist";
                    if let Some(name) = &layer.app {
                        needs.apps.insert(name.to_lowercase());
                    }
                }
            }
        }
    }
    needs
}

pub fn frame(data: &crate::Data, state: Option<&Value>, version: Option<u64>) -> Option<String> {
    if version != Some(data.panel_layout().version) {
        return None;
    }
    let needs = visible_media(data);
    if !needs.sources.player && !needs.sources.mixer {
        return None;
    }
    let mut media = state?.clone();
    if !needs.sources.player {
        media["player"] = Value::Null;
    } else if let Some(player) = media["player"].as_object_mut() {
        if !needs.sources.cover {
            player.remove("cover");
        }
        if !needs.title {
            player.insert("title".into(), Value::from(""));
        }
        if !needs.artist {
            player.insert("artist".into(), Value::from(""));
        }
    }
    if !needs.sources.mixer {
        media["mixer"] = Value::Null;
    } else if !needs.all_apps {
        if let Some(apps) = media["mixer"]["apps"].as_array_mut() {
            apps.retain(|app| {
                app["label"]
                    .as_str()
                    .is_some_and(|label| needs.apps.contains(&label.to_lowercase()))
            });
        }
    }
    Some(serde_json::json!({"type":"media","version":version,"media":media}).to_string())
}

// The only thread allowed to own media session handles. Slow players never
// hold the layout mutex or block USB heartbeats or sensors.
pub fn run(app: App, rx: Receiver<Request>, quit: watch::Receiver<bool>) {
    let mut provider = None;
    let mut next = Instant::now();
    while !*quit.borrow() {
        if let Ok(req) = rx.recv_timeout(next.saturating_duration_since(Instant::now())) {
            let authorized = {
                let s = app.data.blocking_lock();
                if s.controls_allowed()
                    && s.paired.is_some()
                    && *app.session.borrow() == req.session
                {
                    s.viewport.as_ref().and_then(|viewport| {
                        req.input.authorize(
                            s.panel_layout(),
                            &viewport.cards,
                            app.controller.state.borrow().as_ref(),
                        )
                    })
                } else {
                    None
                }
            };
            let Input::Command {
                id, action, target, ..
            } = req.input
            else {
                continue;
            };
            let accepted = !req.reply.is_closed()
                && req.received.elapsed() < Duration::from_millis(900)
                && authorized.is_some_and(|operation| {
                    provider
                        .as_mut()
                        .is_some_and(|p: &mut Media| match operation {
                            Authorized::Ready(value) => p.execute(&action, &target, value),
                            Authorized::Player { toggle } => p
                                .execute_player(&action, &target, None, toggle)
                                .unwrap_or(false),
                            Authorized::Mixer { app, step } => {
                                p.execute_button(&action, &target, step, app.as_deref())
                            }
                        })
                });
            let _ = req.reply.try_send((id, accepted));
            if !accepted && Instant::now() < next {
                continue;
            }
        }
        if *quit.borrow() {
            break;
        }
        let (version, needs) = {
            let s = app.data.blocking_lock();
            // The editor may be previewing a widget that has never been published.
            let needs = if s
                .media_preview
                .is_some_and(|t| t.elapsed() < Duration::from_secs(4))
            {
                Sources {
                    player: true,
                    mixer: true,
                    cover: true,
                }
            } else {
                visible_media(&s).sources
            };
            (s.panel_layout().version, needs)
        };
        let snapshot = if needs.player || needs.mixer {
            Some(provider.get_or_insert_with(Media::new).snapshot(needs))
        } else {
            provider = None;
            None
        };
        let state = app.data.blocking_lock();
        if state.panel_layout().version == version {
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
fn widget_commands_require_the_visible_published_button_and_current_channel() {
    use serde_json::json;
    let mut layout = Layout::default();
    let cards = &mut layout.dashboards.portrait.pages[0].cards;
    cards[1].metric = "media.mixer".into();
    cards[0] = serde_json::from_value(json!({"id":"audio","metric":"widget","label":"Volume","bar":false,"color":"#ffffff",
        "widget":{"id":"sound","name":"Player","width":240,"height":60,"layers":[
            {"id":"plus","kind":"button","action":"volumeUp","app":"Player.exe","x":0,"y":0,"w":120,"h":60,"color":"#ffffff","open":[]},
            {"id":"toggle","kind":"button","action":"playPause","x":120,"y":0,"w":120,"h":60,"color":"#ffffff","open":[]}
        ]}})).unwrap();
    assert!(layout.valid());
    let state = json!({"mixer":{"master":{"id":"main"},"apps":[{"id":"a","label":"player.exe"},{"id":"b","label":"other.exe"}]},
        "player":{"id":"p","playing":true,"controls":["play","pause","next"]}});
    let check = |button, action, target, version, visible| {
        let cmd: Input = serde_json::from_value(json!({"type":"command","id":1,"version":version,
            "card":"audio","button":button,"action":action,"target":target}))
        .unwrap();
        cmd.authorize(
            &layout,
            &if visible {
                ["audio".to_string()].into()
            } else {
                Default::default()
            },
            Some(&state),
        )
    };
    assert_eq!(
        check("plus", "volumeUp", "a", 1, true),
        Some(Authorized::Mixer {
            app: Some("Player.exe".into()),
            step: 5
        })
    );
    assert_eq!(
        check("toggle", "pause", "p", 1, true),
        Some(Authorized::Player { toggle: true })
    );
    assert_eq!(check("toggle", "next", "p", 1, true), None);
    assert_eq!(check("toggle", "play", "p", 1, true), None);
    assert_eq!(check("toggle", "pause", "replaced", 1, true), None);
    for target in ["b", "main", "gone"] {
        assert_eq!(check("plus", "volumeUp", target, 1, true), None);
    }
    assert_eq!(check("plus", "volumeDown", "a", 1, true), None);
    assert_eq!(check("plus", "volumeUp", "a", 2, true), None);
    assert_eq!(check("plus", "volumeUp", "a", 1, false), None);
}

#[test]
fn a_tap_belongs_to_the_layout_the_phone_displayed() {
    let mut layout = Layout::default();
    layout.dashboards.portrait.pages[0].cards[0].metric = "media.mixer".into();
    let id = layout.dashboards.portrait.pages[0].cards[0].id.clone();
    let input: Input = serde_json::from_value(serde_json::json!({"type":"command","version":1,"id":12,"card":id,"action":"mute","target":"session","value":1})).unwrap();
    let visible = [id].into();
    assert_eq!(
        input.authorize(&layout, &visible, None),
        Some(Authorized::Ready(Some(1)))
    );
    layout.version += 1;
    assert_eq!(input.authorize(&layout, &visible, None), None);
    assert!(serde_json::from_str::<Input>(
        r#"{"type":"command","id":12,"action":"mute","target":"session","value":1}"#
    )
    .is_err());
}

#[test]
fn restricts_commands_to_published_controls() {
    assert!(!permitted("widget", "play", None));
    assert!(permitted("media.player", "seek", Some(10)));
    assert!(!permitted("media.player", "volume", Some(20)));
    assert!(!permitted("media.player", "play", Some(1)));
    assert!(permitted("media.mixer", "volume", Some(100)));
    assert!(!permitted("media.mixer", "volume", Some(101)));
    assert!(!permitted("media.mixer", "mute", Some(2)));
    assert!(!permitted("media.mixer", "unknown", None));
}
