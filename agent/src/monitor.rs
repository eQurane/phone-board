use serde::Serialize;
use serde_json::json;
use std::{
    collections::{BTreeMap, BTreeSet},
    time::Instant,
};
use windows_sys::Win32::System::SystemInformation::{
    GetLocalTime, GetPhysicallyInstalledSystemMemory,
};
pub type Values = BTreeMap<String, serde_json::Value>;
use windows_sys::Win32::{
    Foundation::FILETIME,
    System::{
        SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX},
        Threading::GetSystemTimes,
    },
};

#[derive(Clone, Copy)]
pub struct IntervalAverage {
    sum: f64,
    seconds: f64,
    complete: bool,
}

impl Default for IntervalAverage {
    fn default() -> Self {
        Self {
            sum: 0.0,
            seconds: 0.0,
            complete: true,
        }
    }
}

impl IntervalAverage {
    pub fn record(&mut self, sample: Option<f64>, seconds: f64) {
        if let Some(sample) = sample.filter(|_| seconds > 0.0) {
            self.sum += sample * seconds;
            self.seconds += seconds;
        } else {
            self.complete = false;
        }
    }

    pub fn value(self) -> Option<f64> {
        (self.complete && self.seconds > 0.0).then_some(self.sum / self.seconds)
    }
}

pub fn sample_seconds(previous: &mut Option<Instant>, current: Option<Instant>) -> f64 {
    std::mem::replace(previous, current)
        .zip(current)
        .map_or(0.0, |(old, now)| {
            now.saturating_duration_since(old).as_secs_f64()
        })
}

#[derive(Clone, Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Metrics {
    cpu: f64,
    ram: f64,
    #[serde(rename = "usedMiB")]
    used: u64,
    #[serde(rename = "totalMiB")]
    total: u64,
    pub values: Values,
}

#[derive(Clone, Copy)]
struct Sample {
    idle: u64,
    total: u64,
}
fn ticks(t: FILETIME) -> u64 {
    (t.dwHighDateTime as u64) << 32 | t.dwLowDateTime as u64
}
impl Sample {
    fn read() -> Option<Self> {
        let (mut idle, mut kernel, mut user) = Default::default();
        if unsafe { GetSystemTimes(&mut idle, &mut kernel, &mut user) } == 0 {
            return None;
        }
        // The kernel counter already includes idle ticks.
        Some(Self {
            idle: ticks(idle),
            total: ticks(kernel) + ticks(user),
        })
    }
    fn percent(self, prev: Self) -> Option<f64> {
        let elapsed = self.total.checked_sub(prev.total)?;
        if elapsed == 0 {
            return None;
        }
        let busy = elapsed.saturating_sub(self.idle.checked_sub(prev.idle)?);
        Some(percent(busy, elapsed))
    }
}

struct Memory {
    used: u64,
    total: u64,
    percent: f64,
}

impl Memory {
    fn read() -> Option<Self> {
        let mut mem = MEMORYSTATUSEX {
            dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
            ..Default::default()
        };
        if unsafe { GlobalMemoryStatusEx(&mut mem) } == 0 || mem.ullTotalPhys == 0 {
            return None;
        }
        let used = mem.ullTotalPhys.saturating_sub(mem.ullAvailPhys);
        Some(Self {
            percent: percent(used, mem.ullTotalPhys),
            used: used >> 20,
            total: mem.ullTotalPhys >> 20,
        })
    }

    fn collect(&self, due: &BTreeSet<String>, values: &mut Values) {
        if due.contains("ram") {
            values.insert(
                "ram".into(),
                json!({
                    "value": self.percent,
                    "unit": "%",
                    "percent": self.percent,
                    "detail": format!("{:.1} из {:.1} ГиБ", self.used as f64 / 1024., self.total as f64 / 1024.).replace('.', ","),
                    "usedMiB": self.used,
                    "totalMiB": self.total,
                }),
            );
        }
        for (id, mb, percent) in [
            ("ram.used", self.used, self.percent),
            ("ram.free", self.total - self.used, 100. - self.percent),
            ("ram.total", self.total, 100.),
        ] {
            if due.contains(id) {
                values.insert(
                    id.into(),
                    json!({"value": mb as f64 / 1024., "unit": "ГиБ", "percent": percent}),
                );
            }
        }
    }
}
pub fn pc_clock(values: &mut Values) {
    let mut local = Default::default();
    unsafe { GetLocalTime(&mut local) };
    let date = format!("{:02}.{:02}.{:04}", local.wDay, local.wMonth, local.wYear);
    let time = format!(
        "{:02}:{:02}:{:02}",
        local.wHour, local.wMinute, local.wSecond
    );
    for (key, text) in [
        ("date", date.as_str()),
        ("dm", &date[..5]),
        ("time", time.as_str()),
        ("hm", &time[..5]),
    ] {
        values.insert(format!("pc.clock:{key}"), json!({"value":text,"unit":""}));
    }
}

#[derive(Default)]
pub struct Sampler {
    previous: Option<Sample>,
    installed: Option<u64>,
    gpu: crate::gpu::Gpu,
    sensors: crate::sensors::Sensors,
    io: crate::io_metrics::IoMetrics,
}
impl Sampler {
    pub fn measure(&mut self, due: &BTreeSet<String>, active: &BTreeSet<String>) -> Values {
        debug_assert!(due.is_subset(active));
        let mut values = Values::new();
        if !active.contains("cpu") {
            self.previous = None;
        }
        if due.contains("cpu") {
            let now = Sample::read();
            let previous = std::mem::replace(&mut self.previous, now);
            let cpu = now.zip(previous).and_then(|(now, old)| now.percent(old));
            let mut reading = json!({"value": cpu, "unit": "%"});
            if let Some(cpu) = cpu {
                reading["percent"] = json!(cpu);
            }
            values.insert("cpu".into(), reading);
        }
        if ["ram", "ram.used", "ram.free", "ram.total"]
            .iter()
            .any(|&id| due.contains(id))
        {
            if let Some(memory) = Memory::read() {
                memory.collect(due, &mut values);
            }
        }
        if due.contains("ram.installed") {
            let kb = *self.installed.get_or_insert_with(|| {
                let mut size = 0;
                if unsafe { GetPhysicallyInstalledSystemMemory(&mut size) } != 0 {
                    size
                } else {
                    0
                }
            });
            if kb > 0 {
                values.insert(
                    "ram.installed".into(),
                    json!({"value":kb as f64/1048576.,"unit":"ГиБ"}),
                );
            }
        }
        self.gpu.collect(due, active, &mut values);
        self.io.collect(due, active, &mut values);
        self.sensors.collect(due, active, &mut values);
        for key in due {
            if key == "pc.clock" {
                pc_clock(&mut values);
                continue;
            }
            values
                .entry(key.clone())
                .or_insert_with(|| json!({"value":null,"unit":"","detail":"Нет данных"}));
        }
        values
    }

    pub fn snapshot(mut values: Values) -> Metrics {
        let cpu = values
            .get("cpu")
            .and_then(|reading| reading["value"].as_f64());
        let ram = values
            .get_mut("ram")
            .and_then(serde_json::Value::as_object_mut);
        let (ram, used, total) = ram.map_or((None, None, None), |reading| {
            (
                reading.get("value").and_then(serde_json::Value::as_f64),
                reading.remove("usedMiB").and_then(|value| value.as_u64()),
                reading.remove("totalMiB").and_then(|value| value.as_u64()),
            )
        });
        Metrics {
            cpu: cpu.unwrap_or_default(),
            ram: ram.unwrap_or_default(),
            used: used.unwrap_or_default(),
            total: total.unwrap_or_default(),
            values,
        }
    }
}
fn percent(n: u64, d: u64) -> f64 {
    (n as f64 * 1000.0 / d as f64).round() / 10.0
}
#[test]
fn kernel_includes_idle() {
    let a = Sample {
        idle: 150,
        total: 200,
    };
    assert_eq!(a.percent(a), None);
    assert_eq!(
        Sample {
            idle: 180,
            total: 250
        }
        .percent(a),
        Some(40.)
    );
}

#[test]
fn sample_time_after_a_gap_starts_a_new_baseline() {
    use std::time::Duration;

    let start = Instant::now();
    let time = |seconds| start + Duration::from_secs(seconds);
    let mut previous = None;
    assert_eq!(sample_seconds(&mut previous, Some(time(0))), 0.0);
    assert_eq!(sample_seconds(&mut previous, Some(time(1))), 1.0);
    assert_eq!(sample_seconds(&mut previous, None), 0.0);
    assert_eq!(sample_seconds(&mut previous, Some(time(3))), 0.0);
    assert_eq!(sample_seconds(&mut previous, Some(time(5))), 2.0);
}

#[test]
fn snapshot_uses_cached_ram_counters_and_preserves_explicit_nulls() {
    let snapshot = Sampler::snapshot(Values::from([
        ("cpu".into(), json!({"value": null, "unit": "%"})),
        (
            "ram".into(),
            json!({"value": 60.0, "unit": "%", "usedMiB": 60, "totalMiB": 100}),
        ),
    ]));
    assert_eq!(snapshot.cpu, 0.0);
    assert_eq!(snapshot.ram, 60.0);
    assert_eq!(snapshot.used, 60);
    assert_eq!(snapshot.total, 100);
    assert_eq!(snapshot.values["cpu"], json!({"value": null, "unit": "%"}));
    assert_eq!(snapshot.values["ram"], json!({"value": 60.0, "unit": "%"}));
}
