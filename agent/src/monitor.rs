use serde::Serialize;
use windows_sys::Win32::{
    Foundation::FILETIME,
    System::{
        SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX},
        Threading::GetSystemTimes,
    },
};

#[derive(Clone, Copy, Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Metrics {
    cpu: f64,
    ram: f64,
    #[serde(rename = "usedMiB")]
    used: u64,
    #[serde(rename = "totalMiB")]
    total: u64,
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
        })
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
