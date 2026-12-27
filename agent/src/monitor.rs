use serde::Serialize;
use serde_json::json;
use std::collections::{BTreeMap, BTreeSet};
use windows_sys::Win32::System::SystemInformation::GetPhysicallyInstalledSystemMemory;
pub type Values = BTreeMap<String, serde_json::Value>;
use windows_sys::Win32::{
    Foundation::FILETIME,
    System::{
        SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX},
        Threading::GetSystemTimes,
    },
};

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
pub struct Sample {
    idle: u64,
    total: u64,
}
fn ticks(t: FILETIME) -> u64 {
    (t.dwHighDateTime as u64) << 32 | t.dwLowDateTime as u64
}
impl Sample {
    pub fn read() -> Option<Self> {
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
    pub fn metrics(self, prev: Self) -> Option<Metrics> {
        let mut mem = MEMORYSTATUSEX {
            dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
            ..Default::default()
        };
        if unsafe { GlobalMemoryStatusEx(&mut mem) } == 0 || mem.ullTotalPhys == 0 {
            return None;
        }
        let used = mem.ullTotalPhys.saturating_sub(mem.ullAvailPhys);
        Some(Metrics {
            cpu: self.percent(prev)?,
            ram: percent(used, mem.ullTotalPhys),
            used: used >> 20,
            total: mem.ullTotalPhys >> 20,
            values: Values::new(),
        })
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
    pub fn measure(&mut self, wanted: &BTreeSet<String>) -> Option<Metrics> {
        let now = Sample::read();
        let prev = std::mem::replace(&mut self.previous, now);
        let mut m = now?.metrics(prev?)?;
        let v = &mut m.values;
        v.insert(
            "cpu".into(),
            json!({"value":m.cpu,"unit":"%","percent":m.cpu}),
        );
        v.insert("ram".into(),json!({"value":m.ram,"unit":"%","percent":m.ram,
            "detail":format!("{:.1} из {:.1} ГиБ",m.used as f64/1024.,m.total as f64/1024.).replace('.',",")}));
        for (id, mb, percent) in [
            ("ram.used", m.used, m.ram),
            ("ram.free", m.total - m.used, 100. - m.ram),
            ("ram.total", m.total, 100.),
        ] {
            if wanted.contains(id) {
                v.insert(
                    id.into(),
                    json!({"value":mb as f64/1024.,"unit":"ГиБ","percent":percent}),
                );
            }
        }
        if wanted.contains("ram.installed") {
            let kb = *self.installed.get_or_insert_with(|| {
                let mut size = 0;
                if unsafe { GetPhysicallyInstalledSystemMemory(&mut size) } != 0 {
                    size
                } else {
                    0
                }
            });
            if kb > 0 {
                v.insert(
                    "ram.installed".into(),
                    json!({"value":kb as f64/1048576.,"unit":"ГиБ"}),
                );
            }
        }
        self.gpu.collect(wanted, v);
        self.io.collect(wanted, v);
        self.sensors.collect(wanted, v);
        for key in wanted {
            v.entry(key.clone())
                .or_insert_with(|| json!({"value":null,"unit":"","detail":"Нет данных"}));
        }
        Some(m)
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
