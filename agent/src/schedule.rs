use crate::{
    catalog,
    history::History,
    monitor::{Sampler, Values},
    profile::Layout,
    App,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::mpsc::Receiver,
    time::{Duration, Instant},
};
use tokio::sync::watch;

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Always,
    #[default]
    Visible,
    Off,
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Profile {
    Eco,
    #[default]
    Standard,
    Fast,
    Custom,
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Hidden {
    Pause,
    #[default]
    Hybrid,
    Continue,
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Rule {
    mode: Mode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    interval_ms: Option<u64>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields, default)]
pub struct Settings {
    profile: Profile,
    pub minutes: u64,
    hidden: Hidden,
    disconnected: bool,
    rules: BTreeMap<String, Rule>,
}
impl Default for Settings {
    fn default() -> Self {
        Self {
            minutes: 15,
            profile: Profile::Standard,
            hidden: Hidden::Hybrid,
            disconnected: false,
            rules: BTreeMap::new(),
        }
    }
}
impl Settings {
    pub fn is_default(&self) -> bool {
        *self == Self::default()
    }
    pub fn valid(&self) -> bool {
        (1..=60).contains(&self.minutes)
            && self.rules.iter().all(|(id, rule)| {
                catalog::sensor(id).is_some_and(|d| {
                    // The fast RAM preset is 1 s, but a custom counter may run at 500 ms.
                    let minimum = if id.starts_with("process") { 1000 } else { 500 };
                    rule.interval_ms.is_none_or(|ms| {
                        d.intervals()[1] != 0 && (minimum..=60000).contains(&ms) && ms % 500 == 0
                    })
                })
            })
    }
    fn rule(&self, key: &str) -> Rule {
        self.rules.get(base(key)).copied().unwrap_or_default()
    }
    fn interval(&self, key: &str) -> u64 {
        if base(key) == "pc.clock" {
            return 1000;
        }
        let [eco, standard, fast] = catalog::sensor(base(key))
            .expect("validated metric")
            .intervals();
        match self.profile {
            Profile::Eco => eco,
            Profile::Standard => standard,
            Profile::Fast => fast,
            Profile::Custom => self.rule(key).interval_ms.unwrap_or(standard),
        }
    }
}
fn base(key: &str) -> &str {
    key.split_once(':').map_or(key, |p| p.0)
}

// Windows matches executable names without regard to case. Preserve the spelling
// in the layout and on the wire, but share samples and history in the store.
fn reading_key(key: &str) -> String {
    if key.starts_with("process.watch:") {
        key.to_lowercase()
    } else {
        key.to_owned()
    }
}

fn sampling_key(key: &str) -> String {
    if matches!(base(key), "processes.cpu" | "processes.ram" | "pc.clock") {
        return base(key).to_owned();
    }
    if let Some(name) = key.strip_prefix("process.watch:") {
        return format!(
            "process.watch:{}",
            name.strip_suffix(":ram").unwrap_or(name).to_lowercase()
        );
    }
    key.to_owned()
}

#[derive(Default, Debug, Clone, PartialEq, Eq)]
pub struct Viewport {
    pub visible: bool,
    pub cards: BTreeSet<String>,
}

#[derive(Clone, Copy)]
enum Screen<'a> {
    // An editor with no phone paired.
    All,
    Panel(&'a Viewport),
    Waiting,
    Disconnected,
}

#[derive(Default)]
struct Plan {
    active: BTreeMap<String, u64>,
    selected: BTreeSet<String>,
    // Several layout sources can depend on one timer, even across publications.
    sample_keys: BTreeSet<String>,
    charts: BTreeSet<String>,
    disabled: BTreeSet<String>,
    window: u64,
    retain_ms: u64,
    version: u64,
    display: bool,
}

impl Plan {
    fn new(layout: &Layout, screen: Screen<'_>) -> Self {
        let cfg = &layout.monitoring;
        let (always, visible, display) = match screen {
            Screen::All => (true, true, true),
            Screen::Disconnected => (cfg.disconnected, false, false),
            // A fresh viewport gates delivery, not continuous measurements.
            Screen::Waiting => (true, false, false),
            Screen::Panel(v) if v.visible => (true, true, true),
            Screen::Panel(_) => (
                cfg.hidden != Hidden::Pause,
                cfg.hidden == Hidden::Continue,
                false,
            ),
        };
        let mut plan = Self {
            selected: layout.selected(),
            version: layout.version,
            window: cfg.minutes * 60000,
            retain_ms: cfg.minutes * 60000,
            display,
            ..Default::default()
        };
        if always {
            for (id, rule) in &cfg.rules {
                if rule.mode == Mode::Always && id != "process.watch" {
                    plan.active.insert(id.clone(), cfg.interval(id));
                }
            }
        }
        for card in layout.all_cards() {
            let on_screen = visible
                && match screen {
                    Screen::Panel(v) => v.cards.contains(&card.id),
                    _ => true,
                };
            for (key, chart) in card.sources() {
                let sample = sampling_key(&key);
                plan.sample_keys.insert(sample.clone());
                let mode = cfg.rule(&key).mode;
                if mode == Mode::Off {
                    plan.disabled.insert(key);
                    continue;
                }
                if chart {
                    plan.charts.insert(key.clone());
                }
                if (mode == Mode::Always && always) || (mode == Mode::Visible && on_screen) {
                    plan.active.insert(sample, cfg.interval(&key));
                }
            }
        }
        plan
    }
}
// A publication can arrive mid-swipe. Keep sampling shared keys without granting
// the previous viewport permission to stream data for the new version.
#[derive(Default)]
struct PublicationGrace {
    session: u64,
    visible: BTreeSet<String>,
    deadline: Option<u64>,
}

impl PublicationGrace {
    fn plan(&mut self, layout: &Layout, screen: Screen<'_>, session: u64, now: u64) -> Plan {
        let mut plan = Plan::new(layout, screen);
        match screen {
            Screen::Panel(view) if view.visible => {
                self.session = session;
                self.deadline = None;
                self.visible = layout
                    .all_cards()
                    .filter(|card| view.cards.contains(&card.id))
                    .flat_map(|card| card.sources())
                    .map(|(key, _)| sampling_key(&key))
                    .filter(|key| plan.active.contains_key(key))
                    .collect();
            }
            Screen::Waiting if self.session == session && !self.visible.is_empty() => {
                // Two seconds for the longest animation and one for the viewport report.
                let deadline = *self.deadline.get_or_insert(now + 3000);
                self.visible.retain(|key| {
                    now < deadline
                        && plan.sample_keys.contains(key)
                        && layout.monitoring.rule(key).mode != Mode::Off
                });
                for key in &self.visible {
                    plan.active
                        .insert(key.clone(), layout.monitoring.interval(key));
                }
            }
            _ => *self = Self::default(),
        }
        plan
    }
}

#[derive(Default)]
struct Schedule {
    // period and next deadline, in monotonic milliseconds.
    timers: BTreeMap<String, (u64, u64)>,
}
impl Schedule {
    fn due(&mut self, plan: &Plan, now: u64) -> BTreeSet<String> {
        self.timers.retain(|id, _| plan.active.contains_key(id));
        let mut due = BTreeSet::new();
        for (id, &period) in &plan.active {
            let (old, t) = self.timers.entry(id.clone()).or_insert((period, now));
            if *old != period {
                *old = period;
                *t = now;
            }
            if now >= *t {
                due.insert(id.clone());
                // Skip missed ticks after sleep; never emit invented samples.
                *t = (now - *t)
                    .checked_div(period)
                    .map_or(u64::MAX, |elapsed| *t + (elapsed + 1) * period);
            }
        }
        due
    }
    fn delay(&self, now: u64) -> Duration {
        let next = self.timers.values().map(|v| v.1).min().unwrap_or(u64::MAX);
        Duration::from_millis(next.saturating_sub(now).clamp(1, 1000))
    }
}

#[derive(Default)]
struct Store {
    history: BTreeMap<String, History>,
    cache: Values,
}
impl Store {
    fn update(&mut self, plan: &Plan, values: Values, now: u64) {
        self.cache
            .retain(|key, _| plan.active.contains_key(&sampling_key(key)));
        self.history.retain(|key, h| {
            let sample = sampling_key(key);
            if !plan.active.contains_key(&sample) {
                h.record(now, None);
            }
            !key.starts_with("process.watch:") || plan.sample_keys.contains(&sample)
        });
        for (id, reading) in values {
            if !reading["value"].is_string()
                && plan.active.get(&sampling_key(&id)).is_some_and(|p| *p > 0)
            {
                self.history
                    .entry(id.clone())
                    .or_default()
                    .record(now, reading["value"].as_f64());
            }
            self.cache.insert(id, reading);
        }
    }
    fn readings(&mut self, plan: &Plan, now: u64) -> Values {
        plan.selected
            .iter()
            .map(|key| {
                let id = reading_key(key);
                let mut point = self.cache.get(&id).cloned().unwrap_or_else(|| {
                    let detail = if plan.disabled.contains(key) {
                        "Сбор выключен"
                    } else {
                        "Сбор приостановлен"
                    };
                    json!({"value":null, "unit":"", "detail":detail})
                });
                if plan.charts.contains(key) {
                    let series = self
                        .history
                        .get_mut(&id)
                        .map(|h| h.series(now, plan.window))
                        .unwrap_or_default();
                    point["series"] = json!(series);
                }
                (key.clone(), point)
            })
            .collect()
    }
}
pub fn run(app: App, quit: watch::Receiver<bool>, wake: Receiver<()>) {
    let mut sampler = Sampler::default();
    let mut schedule = Schedule::default();
    let mut grace = PublicationGrace::default();
    let mut store = Store::default();
    let epoch = Instant::now();
    let clock = || epoch.elapsed().as_millis() as u64;
    let mut previous = BTreeSet::new();
    let mut refreshing = true;
    while !*quit.borrow() {
        let plan = {
            let s = app.data.blocking_lock();
            let screen = if s.connected {
                s.viewport.as_ref().map_or(Screen::Waiting, Screen::Panel)
            } else if s.paired.is_none() && s.active() {
                Screen::All
            } else {
                Screen::Disconnected
            };
            let mut plan = grace.plan(s.panel_layout(), screen, *app.session.borrow(), clock());
            if s.live.shown.is_some() {
                let published = s.delivery.previous.as_ref().unwrap_or(&s.layout);
                plan.retain_ms = plan.window.max(published.monitoring.minutes * 60_000);
                plan.sample_keys
                    .extend(published.selected().iter().map(|k| sampling_key(k)));
            }
            plan
        };
        let active = plan.active.keys().cloned().collect::<BTreeSet<_>>();
        let now = clock();
        for h in store.history.values_mut() {
            h.trim(now, plan.retain_ms);
        }
        let due = schedule.due(&plan, now);
        let changed = active != previous;
        if changed || !due.is_empty() || refreshing {
            // COM, PDH, NVML and process enumeration never run under the agent lock.
            let readings = if changed || !due.is_empty() {
                sampler.measure(&due, &active)
            } else {
                Values::new()
            };
            let now = clock();
            store.update(&plan, readings, now);
            let metrics = plan
                .display
                .then(|| Sampler::snapshot(store.readings(&plan, now)));
            // Keep enabled sources without cards local to the editor. Sending them
            // over WSS could disclose e.g. process names absent from the layout.
            let background_readings = store
                .cache
                .iter()
                .filter(|(key, _)| !plan.selected.contains(*key))
                .map(|(key, value)| (key.clone(), value.clone()))
                .collect();
            let mut s = app.data.blocking_lock();
            if s.panel_layout().version == plan.version {
                s.background_readings = background_readings;
                app.metrics.send_replace(metrics);
            }
        }
        previous = active;
        refreshing = wake.recv_timeout(schedule.delay(clock())).is_ok();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ids(plan: &Plan) -> Vec<&str> {
        plan.active.keys().map(String::as_str).collect()
    }

    #[test]
    fn watched_cpu_and_ram_share_one_timer_and_keep_independent_readings() {
        let mut layout = Layout::default();
        let cpu = "process.watch:Player.exe";
        let ram = "process.watch:player.exe:ram";
        layout.dashboards.portrait.pages[0].cards = serde_json::from_value(json!([{
            "id":"watch", "metric":"widget", "label":"Player","color":"#abcdef","bar":false,
            "widget":{"id":"player","name":"Player","width":300,"height":100,"layers":[
                {"id":"cpu","kind":"value","x":0,"y":0,"w":90,"h":40,"color":"#abcdef","source":cpu,"open":[]},
                {"id":"ram","kind":"chart","x":0,"y":40,"w":90,"h":40,"color":"#abcdef","source":ram,"open":[]}
            ]}
        }])).unwrap();
        assert!(layout.valid());
        let view = Viewport {
            visible: true,
            cards: ["watch".into()].into(),
        };
        let plan = Plan::new(&layout, Screen::Panel(&view));
        assert_eq!(ids(&plan), ["process.watch:player.exe"]);
        let mut store = Store::default();
        for (now, load, memory) in [(0, json!(0), json!(120)), (3000, json!(null), json!(null))] {
            store.update(
                &plan,
                Values::from([
                    (
                        "process.watch:player.exe".into(),
                        json!({"value":load,"unit":"%"}),
                    ),
                    (ram.into(), json!({"value":memory,"unit":"МиБ"})),
                ]),
                now,
            );
            let values = store.readings(&plan, now);
            assert_eq!(values[cpu]["value"], load);
            assert_eq!(values[ram]["value"], memory);
            assert_eq!(values[ram]["series"][0][1], 120.0);
        }
    }
    #[test]
    fn clock_only_widget_ticks_once_a_second_while_visible() {
        let mut layout = Layout::default();
        let layers: Vec<_> = ["date", "time", "dm", "hm"]
            .into_iter()
            .map(|format| {
                json!({
                    "id":format,"kind":"value","x":0,"y":0,"w":90,"h":40,"color":"#abcdef",
                    "source":format!("pc.clock:{format}"),"open":[]
                })
            })
            .collect();
        layout.dashboards.portrait.pages[0].cards = serde_json::from_value(json!([{
            "id":"clock", "metric":"widget", "label":"PC","color":"#abcdef","bar":false,
            "widget":{"id":"clock","name":"PC","width":300,"height":100,"layers":layers}
        }]))
        .unwrap();
        assert!(layout.valid());
        let view = Viewport {
            visible: true,
            cards: ["clock".into()].into(),
        };
        let plan = Plan::new(&layout, Screen::Panel(&view));
        let mut schedule = Schedule::default();
        let due = schedule.due(&plan, 0);
        assert_eq!(due, ["pc.clock".into()].into());
        let values = Sampler::default().measure(&due, &due);
        let date = values["pc.clock:date"]["value"].as_str().unwrap();
        let time = values["pc.clock:time"]["value"].as_str().unwrap();
        assert_eq!((date.len(), time.len()), (10, 8));
        assert_eq!(values["pc.clock:dm"]["value"], &date[..5]);
        assert_eq!(values["pc.clock:hm"]["value"], &time[..5]);
        assert!(schedule.due(&plan, 999).is_empty());
        assert_eq!(schedule.due(&plan, 1000), due);
        assert!(schedule
            .due(&Plan::new(&layout, Screen::Disconnected), 2000)
            .is_empty());
    }

    #[test]
    fn ranks_share_the_top_timer_across_a_cancelled_swipe() {
        let mut layout = Layout::default();
        let card = |id, source| {
            json!({
                "id":id,"metric":"widget","label":"Top","color":"#abcdef","bar":false,
                "widget":{"id":"top","name":"Top","width":300,"height":100,"layers":[
                    {"id":"name","kind":"value","x":0,"y":0,"w":90,"h":40,"color":"#abcdef","source":"processes.cpu:5:name","open":[]},
                    {"id":"plot","kind":"chart","x":0,"y":40,"w":90,"h":40,"color":"#abcdef","source":"processes.cpu:1:value","open":["source"]}
                ]},"overrides":{"plot:source":source}
            })
        };
        layout.dashboards.portrait.pages = serde_json::from_value(json!([
            {"id":"one","name":"One","cards":[card("a","processes.cpu:5:value")]},
            {"id":"two","name":"Two","cards":[card("b","processes.ram:1:value")]}
        ]))
        .unwrap();
        assert!(layout.valid());
        let mut schedule = Schedule::default();
        let mut view = Viewport {
            visible: true,
            cards: ["a".into()].into(),
        };
        let plan = |v: &Viewport| Plan::new(&layout, Screen::Panel(v));
        assert_eq!(
            schedule.due(&plan(&view), 0),
            ["processes.cpu".into()].into()
        );
        view.cards.insert("b".into());
        assert_eq!(
            schedule.due(&plan(&view), 500),
            ["processes.ram".into()].into()
        );
        view.cards.remove("b");
        assert_eq!(
            schedule.due(&plan(&view), 3500),
            ["processes.cpu".into()].into()
        );
        // Changing both ranks still uses the same underlying CPU sample.
        let mut grace = PublicationGrace::default();
        grace.plan(&layout, Screen::Panel(&view), 1, 3500);
        layout.version += 1;
        let mut changed = card("a", "processes.cpu:2:value");
        changed["widget"]["layers"][0]["source"] = json!("processes.cpu:2:name");
        layout.dashboards.portrait.pages.truncate(1);
        layout.dashboards.portrait.pages[0].cards =
            serde_json::from_value(json!([changed])).unwrap();
        assert!(layout.valid());
        let pending = grace.plan(&layout, Screen::Waiting, 1, 3600);
        assert_eq!(ids(&pending), ["processes.cpu"]);
        assert!(schedule.due(&pending, 3600).is_empty());
        let resumed = grace.plan(&layout, Screen::Panel(&view), 1, 3700);
        assert!(schedule.due(&resumed, 3700).is_empty());
        assert_eq!(
            schedule.due(&resumed, 6000),
            ["processes.cpu".into()].into()
        );
    }

    #[test]
    fn hidden_containers_skip_sources_but_locks_do_not() {
        let mut layout = Layout::default();
        layout.dashboards.portrait.pages = serde_json::from_value(json!([{
            "id":"page","name":"PC","cards":[{
                "id":"card","label":"PC","color":"#abcdef","metric":"widget","bar":false,
                "widget":{"id":"meter","name":"PC","width":300,"height":120,"mode":"responsive","layers":[
                    {"id":"load","parent":"row","kind":"ring","source":"gpu","x":0,"y":0,"w":40,"h":40,"color":"#abcdef","open":[]},
                    {"id":"row","parent":"box","kind":"row","widthMode":"fill","gap":5,"x":0,"y":0,"w":80,"h":40,"color":"#abcdef","open":[]},
                    {"id":"box","kind":"group","hidden":true,"x":0,"y":0,"w":120,"h":60,"color":"#abcdef","open":[]},
                    {"id":"graph","locked":true,"kind":"chart","source":"ram","x":0,"y":0,"w":90,"h":40,"color":"#abcdef","open":[]}
                ]}
            }]
        }])).unwrap();
        assert!(layout.valid());
        let view = Viewport {
            visible: true,
            cards: ["card".into()].into(),
        };
        assert_eq!(ids(&Plan::new(&layout, Screen::Panel(&view))), ["ram"]);
    }

    #[test]
    fn swipe_and_cancel_resolve_all_widget_sources_once() {
        let mut layout = Layout::default();
        let card = |id, source| {
            json!({
                "id":id, "label":"PC", "color":"#abcdef","metric":"widget","bar":false,
                "widget":{"id":"display","name":"PC","width":300,"height":100,"layers":[
                    {"id":"cpu","x":0,"y":0,"w":40,"h":40,"color":"#abcdef","kind":"ring","source":"cpu","open":[]},
                    {"id":"graph","x":0,"y":40,"w":90,"h":40,"color":"#abcdef","kind":"chart","source":"gpu","open":["source"]},
                    {"id":"load","x":50,"y":0,"w":40,"h":40,"color":"#abcdef","kind":"value","source":"gpu","open":[]}
                ]}, "overrides":{"graph:source":source}
            })
        };
        layout.dashboards.portrait.pages = serde_json::from_value(json!([
            {"id":"one","name":"One","cards":[card("a","gpu")]},
            {"id":"two","name":"Two","cards":[card("b","ram")]}
        ]))
        .unwrap();
        assert!(layout.valid());
        let mut view = Viewport {
            visible: true,
            cards: ["a".into(), "b".into()].into(),
        };
        let swipe = Plan::new(&layout, Screen::Panel(&view));
        assert_eq!(ids(&swipe), ["cpu", "gpu", "ram"]);
        assert_eq!(swipe.charts, ["gpu".into(), "ram".into()].into());
        view.cards.remove("b");
        assert_eq!(
            ids(&Plan::new(&layout, Screen::Panel(&view))),
            ["cpu", "gpu"]
        );
    }

    #[test]
    fn usb_hidden_and_off_have_distinct_meanings() {
        let mut l = Layout {
            monitoring: serde_json::from_value(json!({"rules":{
                "cpu":{"mode":"always"},"gpu":{"mode":"off"},"net.rx":{"mode":"always"}
            }}))
            .unwrap(),
            ..Default::default()
        };
        let mut gpu = l.dashboards.portrait.pages[0].cards[0].clone();
        gpu.metric = "gpu".into();
        gpu.id = "new".into();
        l.dashboards.portrait.pages[0].cards.push(gpu);
        let mut view = Viewport {
            visible: true,
            cards: ["ram".into(), "new".into()].into(),
        };
        assert_eq!(
            ids(&Plan::new(&l, Screen::Panel(&view))),
            ["cpu", "net.rx", "ram"]
        );
        view.visible = false;
        assert_eq!(ids(&Plan::new(&l, Screen::Panel(&view))), ["cpu", "net.rx"]);
        l.monitoring.hidden = Hidden::Continue;
        assert_eq!(
            ids(&Plan::new(&l, Screen::Panel(&view))),
            ["cpu", "net.rx", "ram"]
        );
        l.monitoring.hidden = Hidden::Pause;
        assert!(Plan::new(&l, Screen::Panel(&view)).active.is_empty());
        assert!(Plan::new(&l, Screen::Disconnected).active.is_empty());
        l.monitoring.disconnected = true;
        let awaiting = Plan::new(&l, Screen::Waiting);
        assert!(!awaiting.display);
        assert_eq!(ids(&awaiting), ["cpu", "net.rx"]);
        assert_eq!(ids(&Plan::new(&l, Screen::Disconnected)), ["cpu", "net.rx"]);
    }

    #[test]
    fn publication_keeps_only_shared_visible_measurements_for_three_seconds() {
        let mut layout = Layout::default();
        let view = Viewport {
            visible: true,
            cards: ["cpu".into(), "ram".into()].into(),
        };
        let mut grace = PublicationGrace::default();
        let before = grace.plan(&layout, Screen::Panel(&view), 1, 0);
        assert_eq!(ids(&before), ["cpu", "ram"]);
        layout.version += 1;
        layout.monitoring.rules.insert(
            "ram".into(),
            Rule {
                mode: Mode::Off,
                interval_ms: None,
            },
        );
        let mut gpu = layout.dashboards.portrait.pages[0].cards[0].clone();
        gpu.metric = "gpu".into();
        gpu.id = "new".into();
        layout.dashboards.portrait.pages[0].cards.push(gpu);
        let pending = grace.plan(&layout, Screen::Waiting, 1, 100);
        assert_eq!(ids(&pending), ["cpu"]);
        assert!(!pending.display);
        layout.version += 1;
        assert_eq!(ids(&grace.plan(&layout, Screen::Waiting, 1, 3099)), ["cpu"]);
        assert!(grace
            .plan(&layout, Screen::Waiting, 1, 3100)
            .active
            .is_empty());

        grace.plan(&layout, Screen::Panel(&view), 1, 3200);
        assert!(grace
            .plan(&layout, Screen::Waiting, 2, 3201)
            .active
            .is_empty());
        grace.plan(&layout, Screen::Panel(&view), 2, 3300);
        for dashboard in [
            &mut layout.dashboards.portrait,
            &mut layout.dashboards.landscape,
        ] {
            dashboard.pages[0].cards.retain(|card| card.metric != "cpu");
        }
        assert!(grace
            .plan(&layout, Screen::Waiting, 2, 3301)
            .active
            .is_empty());
    }

    #[test]
    fn orientation_switch_replaces_visible_sources_and_keeps_always_sources() {
        let mut layout = Layout::default();
        let mut wide = layout.dashboards.portrait.pages[0].cards[0].clone();
        wide.id = "wide-network".into();
        wide.metric = "net.rx".into();
        wide.chart = true;
        layout.dashboards.landscape.pages[0].cards = vec![wide];
        layout.monitoring.rules.insert(
            "cpu".into(),
            Rule {
                mode: Mode::Always,
                ..Default::default()
            },
        );
        let mut view = Viewport {
            visible: true,
            cards: ["cpu".into(), "ram".into()].into(),
        };

        let portrait = Plan::new(&layout, Screen::Panel(&view));
        assert_eq!(ids(&portrait), ["cpu", "ram"]);
        assert_eq!(
            portrait.selected,
            ["cpu".into(), "net.rx".into(), "ram".into()].into()
        );
        view.cards = ["wide-network".into()].into();
        let landscape = Plan::new(&layout, Screen::Panel(&view));
        assert_eq!(ids(&landscape), ["cpu", "net.rx"]);
        assert_eq!(landscape.charts, ["net.rx".into()].into());
        view.visible = false;
        layout.monitoring.hidden = Hidden::Continue;
        assert_eq!(
            ids(&Plan::new(&layout, Screen::Panel(&view))),
            ["cpu", "net.rx"]
        );
    }
    #[test]
    fn custom_intervals_deduplicate_and_do_not_drift() {
        let mut l = Layout::default();
        l.dashboards.landscape.pages[0].cards.clear();
        l.dashboards.portrait.pages[0].cards[0].metric = "net.rx".into();
        l.dashboards.portrait.pages[0].cards[1].metric = "net.tx".into();
        for i in 0..4 {
            let mut copy = l.dashboards.portrait.pages[0].cards[0].clone();
            copy.id = format!("c{i}");
            l.dashboards.portrait.pages[0].cards.push(copy);
        }
        l.monitoring = serde_json::from_value(json!({"profile":"custom","rules":{
            "net.rx":{"mode":"visible","intervalMs":500},
            "net.tx":{"mode":"visible","intervalMs":2000}
        }}))
        .unwrap();
        assert!(l.valid());
        let plan = Plan::new(&l, Screen::All);
        assert_eq!(plan.active.len(), 2);
        let mut schedule = Schedule::default();
        assert_eq!(schedule.due(&plan, 0).len(), 2);
        for t in [501, 1004, 1503] {
            assert_eq!(schedule.due(&plan, t), ["net.rx".into()].into());
        }
        assert_eq!(schedule.due(&plan, 2000).len(), 2);
        assert!(schedule.due(&plan, 2001).is_empty());
        l.monitoring.rules.get_mut("net.rx").unwrap().mode = Mode::Off;
        let plan = Plan::new(&l, Screen::All);
        assert!(schedule.due(&plan, 2500).is_empty());
        assert_eq!(schedule.due(&plan, 4000), ["net.tx".into()].into());
        l.monitoring.profile = Profile::Fast;
        assert_eq!(l.monitoring.interval("net.tx"), 500);
        l.monitoring.profile = Profile::Custom;
        assert_eq!(l.monitoring.interval("net.tx"), 2000);
    }
    #[test]
    fn rules_reject_unknown_sources_static_rates_and_unsafe_limits() {
        let fast_ram: Settings = serde_json::from_value(
            json!({"rules":{"ram.used":{"mode":"always","intervalMs":500}}}),
        )
        .unwrap();
        assert!(fast_ram.valid());
        for invalid in [
            json!({"minutes":0}),
            json!({"minutes":61}),
            json!({"rules":{"media.player":{"mode":"always"}}}),
            json!({"rules":{"unknown":{"mode":"off"}}}),
            json!({"rules":{"cpu.model":{"mode":"visible","intervalMs":500}}}),
            json!({"rules":{"process.watch":{"mode":"always","intervalMs":500}}}),
            json!({"rules":{"ram":{"mode":"always","intervalMs":999}}}),
        ] {
            let settings: Settings = serde_json::from_value(invalid).unwrap();
            assert!(!settings.valid());
        }
        let mut l = Layout::default();
        l.dashboards.portrait.pages[0].cards[0].chart = true;
        assert!(l.valid());
        l.dashboards.portrait.pages[0].cards[0].metric = "cpu.model".into();
        assert!(!l.valid());
    }
    #[test]
    fn pause_removes_stale_values_and_splits_history() {
        let mut l = Layout::default();
        l.dashboards.portrait.pages[0].cards[1].chart = true;
        let plan = Plan::new(&l, Screen::All);
        let mut store = Store::default();
        let data = Values::from([("ram".into(), json!({"value":51.0,"unit":"%"}))]);
        store.update(&plan, data.clone(), 0);
        store.update(&Plan::new(&l, Screen::Disconnected), Values::new(), 1000);
        assert!(store.cache.is_empty());
        store.update(&plan, data, 3000);
        let values = store.readings(&plan, 3000);
        assert!(values["ram"]["series"][1][1].is_null());
        assert_eq!(values["ram"]["series"].as_array().unwrap().len(), 3);
    }
}
