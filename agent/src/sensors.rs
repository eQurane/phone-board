use crate::monitor::Values;
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    mem::{offset_of, size_of, size_of_val},
    ptr::{null, null_mut},
    time::{Duration, Instant},
};
use windows_sys::{
    core::w,
    Win32::{
        Foundation::{
            CloseHandle, GetLastError, ERROR_NO_MORE_FILES, FILETIME, HANDLE, INVALID_HANDLE_VALUE,
        },
        System::{
            Diagnostics::ToolHelp::{
                CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
                TH32CS_SNAPPROCESS,
            },
            Performance::{
                PdhAddEnglishCounterW, PdhCloseQuery, PdhCollectQueryData,
                PdhGetFormattedCounterValue, PdhOpenQueryW, PDH_CSTATUS_NEW_DATA,
                PDH_CSTATUS_VALID_DATA, PDH_FMT_COUNTERVALUE, PDH_FMT_DOUBLE, PDH_HCOUNTER,
                PDH_HQUERY,
            },
            Power::{CallNtPowerInformation, ProcessorInformation, PROCESSOR_POWER_INFORMATION},
            ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS},
            Registry::{RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ},
            SystemInformation::{
                GetLogicalProcessorInformationEx, RelationProcessorCore, GROUP_AFFINITY,
                PROCESSOR_RELATIONSHIP, SYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX,
            },
            Threading::{
                GetActiveProcessorCount, GetProcessTimes, OpenProcess, ALL_PROCESSOR_GROUPS,
                PROCESS_QUERY_LIMITED_INFORMATION,
            },
        },
    },
};

const PROCESS_INTERVAL: Duration = Duration::from_secs(3);
const WATCH_PREFIX: &str = "process.watch:";
const MIB: f64 = 1_048_576.0;

#[derive(Default)]
pub struct Sensors {
    cpu_model: Option<String>,
    cpu_usage: Option<CpuUsage>,
    processes: Processes,
}

impl Sensors {
    pub fn collect(&mut self, wanted: &BTreeSet<String>, values: &mut Values) {
        if wanted.contains("cpu.model") {
            if self.cpu_model.is_none() {
                self.cpu_model = cpu_model();
            }
            values.insert(
                "cpu.model".into(),
                json!({"value": self.cpu_model, "unit": ""}),
            );
        }
        if wanted.contains("cpu.frequency") {
            values.insert(
                "cpu.frequency".into(),
                json!({"value": cpu_frequency(), "unit": "МГц"}),
            );
        }
        self.collect_cpu_usage(wanted, values);
        self.processes.collect(wanted, values);
    }

    fn collect_cpu_usage(&mut self, wanted: &BTreeSet<String>, values: &mut Values) {
        let physical = wanted.contains("cpu.cores");
        let logical = wanted.contains("cpu.logical");
        let peak = wanted.contains("cpu.peak");
        if !(physical || logical || peak) {
            self.cpu_usage = None;
            return;
        }
        if self.cpu_usage.is_none() {
            self.cpu_usage = CpuUsage::open();
        }
        let samples = self.cpu_usage.as_ref().map(CpuUsage::read);
        let (cores, threads) = samples.unwrap_or_default();
        if physical {
            values.insert("cpu.cores".into(), utilization_list(&cores));
        }
        if logical {
            values.insert("cpu.logical".into(), utilization_list(&threads));
        }
        if peak {
            let max = max_usage(&cores).map(round);
            values.insert(
                "cpu.peak".into(),
                with_percent(json!({"value": max, "unit": "%"}), max),
            );
        }
    }
}

fn cpu_model() -> Option<String> {
    let mut value = [0u16; 256];
    let mut size = size_of_val(&value) as u32;
    let status = unsafe {
        RegGetValueW(
            HKEY_LOCAL_MACHINE,
            w!("HARDWARE\\DESCRIPTION\\System\\CentralProcessor\\0"),
            w!("ProcessorNameString"),
            RRF_RT_REG_SZ,
            null_mut(),
            value.as_mut_ptr().cast(),
            &mut size,
        )
    };
    if status != 0 {
        return None;
    }
    let name = utf16_field(&value).trim().to_owned();
    (!name.is_empty()).then_some(name)
}

fn cpu_frequency() -> Option<u32> {
    let count = unsafe { GetActiveProcessorCount(ALL_PROCESSOR_GROUPS) };
    if count == 0 {
        return None;
    }
    let mut info = vec![PROCESSOR_POWER_INFORMATION::default(); count as usize];
    if unsafe {
        CallNtPowerInformation(
            ProcessorInformation,
            null(),
            0,
            info.as_mut_ptr().cast(),
            size_of_val(info.as_slice()) as u32,
        )
    } != 0
    {
        return None;
    }
    let mut total = 0u64;
    let mut observed = 0;
    for cpu in info.iter().filter(|cpu| cpu.CurrentMhz != 0) {
        total += u64::from(cpu.CurrentMhz);
        observed += 1;
    }
    total.checked_div(observed).map(|average| average as u32)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
struct LogicalCpu {
    group: u16,
    number: u32,
}

type Core = Vec<LogicalCpu>;
type UsageRows = Vec<(String, Option<f64>)>;

struct CpuUsage {
    query: PDH_HQUERY,
    cores: Vec<Core>,
    counters: BTreeMap<LogicalCpu, PDH_HCOUNTER>,
}

// The query owns its counters. It is used only by the monitoring task and may move
// between worker threads. PDH query and counter handles have no thread affinity.
unsafe impl Send for CpuUsage {}

impl CpuUsage {
    fn open() -> Option<Self> {
        let cores = read_topology()?;
        let mut query = null_mut();
        if unsafe { PdhOpenQueryW(null(), 0, &mut query) } != 0 {
            return None;
        }
        let mut usage = Self {
            query,
            cores,
            counters: BTreeMap::new(),
        };
        for cpu in usage.cores.iter().flatten() {
            // This instance name contains processor group and position in the group.
            // English counter paths are translated by PDH to the installed locale.
            let path: Vec<u16> = format!(
                r"\Processor Information({},{})\% Processor Time",
                cpu.group, cpu.number
            )
            .encode_utf16()
            .chain([0])
            .collect();
            let mut counter = null_mut();
            if unsafe { PdhAddEnglishCounterW(query, path.as_ptr(), 0, &mut counter) } == 0 {
                usage.counters.insert(*cpu, counter);
            }
        }
        (!usage.counters.is_empty()).then_some(usage)
    }

    fn read(&self) -> (UsageRows, UsageRows) {
        if unsafe { PdhCollectQueryData(self.query) } != 0 {
            return Default::default();
        }
        let counts: BTreeMap<_, _> = self
            .counters
            .iter()
            .map(|(&cpu, &counter)| (cpu, read_usage(counter)))
            .collect();
        let cores = self
            .cores
            .iter()
            .enumerate()
            .map(|(i, core)| {
                let mean = sibling_mean(core, &counts);
                (format!("Ядро {}", i + 1), mean)
            })
            .collect();
        let threads = self
            .cores
            .iter()
            .flatten()
            .copied()
            .collect::<BTreeSet<_>>()
            .into_iter()
            .enumerate()
            .map(|(i, cpu)| {
                (
                    format!("Поток {}", i + 1),
                    counts.get(&cpu).copied().flatten(),
                )
            })
            .collect();
        (cores, threads)
    }
}

impl Drop for CpuUsage {
    fn drop(&mut self) {
        unsafe { PdhCloseQuery(self.query) };
    }
}

fn read_topology() -> Option<Vec<Core>> {
    let mut length = 0u32;
    unsafe { GetLogicalProcessorInformationEx(RelationProcessorCore, null_mut(), &mut length) };
    if length == 0 {
        return None;
    }
    // Use aligned, initialized backing storage for the variable-length records.
    let mut storage = vec![0u64; (length as usize).div_ceil(size_of::<u64>())];
    if unsafe {
        GetLogicalProcessorInformationEx(
            RelationProcessorCore,
            storage.as_mut_ptr().cast(),
            &mut length,
        )
    } == 0
        || length as usize > size_of_val(storage.as_slice())
    {
        return None;
    }
    let bytes = unsafe { std::slice::from_raw_parts(storage.as_ptr().cast(), length as usize) };
    let mut records = bytes;
    let mut cores = Vec::new();
    let processor_offset = offset_of!(SYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX, Anonymous);
    let size_offset = offset_of!(SYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX, Size);
    let masks_offset = offset_of!(PROCESSOR_RELATIONSHIP, GroupMask);
    while !records.is_empty() {
        let size = u32::from_ne_bytes(records.get(size_offset..size_offset + 4)?.try_into().ok()?)
            as usize;
        let processor = records.get(processor_offset..size)?;
        if processor.len() < size_of::<PROCESSOR_RELATIONSHIP>() {
            return None;
        }
        let group_count_offset = offset_of!(PROCESSOR_RELATIONSHIP, GroupCount);
        let group_count = u16::from_ne_bytes(
            processor
                .get(group_count_offset..group_count_offset + 2)?
                .try_into()
                .ok()?,
        );
        let mut core = Vec::new();
        for group in 0..usize::from(group_count) {
            let start = masks_offset + group * size_of::<GROUP_AFFINITY>();
            let mask = processor.get(start..start + size_of::<GROUP_AFFINITY>())?;
            // GROUP_AFFINITY contains only integer fields, and mask has the full record size.
            let affinity = unsafe { mask.as_ptr().cast::<GROUP_AFFINITY>().read_unaligned() };
            for number in 0..usize::BITS {
                if affinity.Mask & (1usize << number) != 0 {
                    core.push(LogicalCpu {
                        group: affinity.Group,
                        number,
                    });
                }
            }
        }
        if !core.is_empty() {
            core.sort_unstable();
            cores.push(core);
        }
        records = records.get(size..)?;
    }
    cores.sort_unstable();
    (!cores.is_empty()).then_some(cores)
}

fn read_usage(counter: PDH_HCOUNTER) -> Option<f64> {
    let mut value = PDH_FMT_COUNTERVALUE::default();
    if unsafe { PdhGetFormattedCounterValue(counter, PDH_FMT_DOUBLE, null_mut(), &mut value) } != 0
        || !matches!(value.CStatus, PDH_CSTATUS_VALID_DATA | PDH_CSTATUS_NEW_DATA)
    {
        return None;
    }
    let percentage = unsafe { value.Anonymous.doubleValue };
    percentage.is_finite().then(|| percentage.clamp(0.0, 100.0))
}

fn sibling_mean(core: &[LogicalCpu], usage: &BTreeMap<LogicalCpu, Option<f64>>) -> Option<f64> {
    let sum = core.iter().try_fold(0.0, |sum, cpu| {
        Some(sum + usage.get(cpu).copied().flatten()?)
    })?;
    (!core.is_empty()).then_some(sum / core.len() as f64)
}

fn max_usage(list: &UsageRows) -> Option<f64> {
    list.iter().filter_map(|(_, usage)| *usage).reduce(f64::max)
}

fn utilization_list(list: &UsageRows) -> Value {
    let max = max_usage(list).map(round);
    let rows: Vec<_> = list
        .iter()
        .map(|(label, usage)| row(label, *usage, "%"))
        .collect();
    with_percent(json!({"value": max, "unit": "%", "rows": rows}), max)
}

#[derive(Default)]
struct Processes {
    previous: HashMap<u32, ProcessTime>,
    last: Option<(Instant, Values)>,
}

impl Processes {
    fn collect(&mut self, wanted: &BTreeSet<String>, values: &mut Values) {
        let keys: BTreeSet<_> = wanted
            .iter()
            .map(String::as_str)
            .filter(|key| {
                matches!(*key, "processes.cpu" | "processes.ram" | "processes.count")
                    || key.starts_with(WATCH_PREFIX)
            })
            .collect();
        if keys.is_empty() {
            self.previous.clear();
            self.last = None;
            return;
        }
        let now = Instant::now();
        if let Some((time, cached)) = &self.last {
            if now.duration_since(*time) < PROCESS_INTERVAL
                && cached.keys().map(String::as_str).eq(keys.iter().copied())
            {
                values.extend(cached.clone());
                return;
            }
        }
        let fresh = self.read(&keys);
        values.extend(fresh.clone());
        self.last = Some((now, fresh));
    }

    fn read(&mut self, keys: &BTreeSet<&str>) -> Values {
        let mut readings = Values::new();
        let Some(entries) = snapshot_processes() else {
            self.previous.clear();
            for &key in keys {
                let unit = match key {
                    "processes.ram" => "МиБ",
                    "processes.count" => "",
                    _ => "%",
                };
                readings.insert(key.into(), json!({"value": null, "unit": unit}));
            }
            return readings;
        };
        if keys.contains("processes.count") {
            readings.insert(
                "processes.count".into(),
                json!({"value": entries.len(), "unit": ""}),
            );
        }
        let rank_cpu = keys.contains("processes.cpu");
        let rank_ram = keys.contains("processes.ram");
        let watch: Vec<_> = keys
            .iter()
            .filter_map(|&key| Some((key, key.strip_prefix(WATCH_PREFIX)?.to_lowercase())))
            .collect();
        let cpus = if rank_cpu || !watch.is_empty() {
            unsafe { GetActiveProcessorCount(ALL_PROCESSOR_GROUPS) }
        } else {
            0
        };
        let mut previous = std::mem::take(&mut self.previous);
        let mut observed = Vec::new();
        for (pid, name) in entries {
            let folded = (!watch.is_empty()).then(|| name.to_lowercase());
            let watched = folded
                .as_ref()
                .is_some_and(|folded| watch.iter().any(|(_, name)| name == folded));
            let get_cpu = rank_cpu || watched;
            let get_ram = rank_ram || watched;
            if !(get_cpu || get_ram) {
                continue;
            }
            let (time, ram) = read_process(pid, get_cpu, get_ram);
            let cpu = time
                .zip(previous.remove(&pid))
                .and_then(|(now, then)| now.usage(then, cpus));
            if let Some(time) = time {
                self.previous.insert(pid, time);
            }
            observed.push(ObservedProcess {
                pid,
                name,
                folded,
                cpu,
                ram,
            });
        }
        if rank_cpu {
            readings.insert(
                "processes.cpu".into(),
                process_list(&observed, |p| p.cpu, "%"),
            );
        }
        if rank_ram {
            readings.insert(
                "processes.ram".into(),
                process_list(&observed, |p| p.ram, "МиБ"),
            );
        }
        for (key, name) in watch {
            let matches = observed.iter().filter(|p| p.folded.as_ref() == Some(&name));
            let instances = matches.clone().count();
            let cpu = process_sum(matches.clone(), |p| p.cpu).map(|v| v.min(100.0));
            let ram = process_sum(matches, |p| p.ram);
            readings.insert(
                key.into(),
                with_percent(
                    json!({
                        "value": cpu.map(round),
                        "unit": "%",
                        "detail": format!("Экз.: {instances}"),
                        "rows": [row("CPU", cpu, "%"), row("RAM", ram, "МиБ")]
                    }),
                    cpu.map(round),
                ),
            );
        }
        readings
    }
}

struct Handle(HANDLE);

impl Drop for Handle {
    fn drop(&mut self) {
        unsafe { CloseHandle(self.0) };
    }
}

fn snapshot_processes() -> Option<Vec<(u32, String)>> {
    let raw = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if raw == INVALID_HANDLE_VALUE {
        return None;
    }
    let snapshot = Handle(raw);
    let mut entry = PROCESSENTRY32W {
        dwSize: size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    if unsafe { Process32FirstW(snapshot.0, &mut entry) } == 0 {
        return None;
    }
    let mut processes = Vec::new();
    loop {
        // PID 0 represents idle time rather than a running process.
        if entry.th32ProcessID != 0 {
            processes.push((entry.th32ProcessID, utf16_field(&entry.szExeFile)));
        }
        if unsafe { Process32NextW(snapshot.0, &mut entry) } == 0 {
            return (unsafe { GetLastError() } == ERROR_NO_MORE_FILES).then_some(processes);
        }
    }
}

struct ObservedProcess {
    pid: u32,
    name: String,
    folded: Option<String>,
    cpu: Option<f64>,
    ram: Option<f64>,
}

#[derive(Clone, Copy)]
struct ProcessTime {
    creation: u64,
    ticks: u64,
    observed: Instant,
}

impl ProcessTime {
    fn usage(self, previous: Self, cpus: u32) -> Option<f64> {
        if self.creation != previous.creation || cpus == 0 {
            return None;
        }
        let elapsed = self
            .observed
            .checked_duration_since(previous.observed)?
            .as_secs_f64();
        let ticks = self.ticks.checked_sub(previous.ticks)?;
        (elapsed > 0.0).then(|| (ticks as f64 / (100_000.0 * elapsed * f64::from(cpus))).min(100.0))
    }
}

fn read_process(pid: u32, get_cpu: bool, get_ram: bool) -> (Option<ProcessTime>, Option<f64>) {
    let raw = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if raw.is_null() {
        return (None, None);
    }
    let handle = Handle(raw);
    let cpu = get_cpu.then(|| process_time(handle.0)).flatten();
    let ram = get_ram.then(|| process_ram(handle.0)).flatten();
    (cpu, ram)
}

fn process_time(handle: HANDLE) -> Option<ProcessTime> {
    let (mut creation, mut exit, mut kernel, mut user) = Default::default();
    let observed = Instant::now();
    if unsafe { GetProcessTimes(handle, &mut creation, &mut exit, &mut kernel, &mut user) } == 0 {
        return None;
    }
    Some(ProcessTime {
        creation: filetime(creation),
        ticks: filetime(kernel) + filetime(user),
        observed,
    })
}

fn process_ram(handle: HANDLE) -> Option<f64> {
    let mut memory = PROCESS_MEMORY_COUNTERS {
        cb: size_of::<PROCESS_MEMORY_COUNTERS>() as u32,
        ..Default::default()
    };
    (unsafe { K32GetProcessMemoryInfo(handle, &mut memory, memory.cb) } != 0)
        .then_some(memory.WorkingSetSize as f64 / MIB)
}

fn process_list(
    processes: &[ObservedProcess],
    reading: fn(&ObservedProcess) -> Option<f64>,
    unit: &str,
) -> Value {
    let mut ranked: Vec<_> = processes
        .iter()
        .filter_map(|p| Some((p, reading(p)?)))
        .collect();
    ranked.sort_unstable_by(|(a, av), (b, bv)| bv.total_cmp(av).then(a.pid.cmp(&b.pid)));
    let rows: Vec<_> = ranked
        .iter()
        .take(5)
        .map(|(p, value)| row(&format!("{} ({})", p.name, p.pid), Some(*value), unit))
        .collect();
    let value = ranked.first().map(|(_, v)| round(*v));
    let percent = (unit == "%").then_some(value).flatten();
    with_percent(json!({"value": value, "unit": unit, "rows": rows}), percent)
}

fn process_sum<'a>(
    processes: impl Iterator<Item = &'a ObservedProcess>,
    reading: fn(&ObservedProcess) -> Option<f64>,
) -> Option<f64> {
    let mut observed = false;
    let mut sum = 0.0;
    for process in processes {
        sum += reading(process)?;
        observed = true;
    }
    observed.then_some(sum)
}

fn utf16_field(value: &[u16]) -> String {
    let end = value.iter().position(|&c| c == 0).unwrap_or(value.len());
    String::from_utf16_lossy(&value[..end])
}

fn filetime(value: FILETIME) -> u64 {
    u64::from(value.dwHighDateTime) << 32 | u64::from(value.dwLowDateTime)
}

fn round(value: f64) -> f64 {
    (value * 10.0).round() / 10.0
}

fn with_percent(mut reading: Value, percent: Option<f64>) -> Value {
    if let Some(percent) = percent {
        reading["percent"] = json!(percent);
    }
    reading
}

fn row(label: &str, value: Option<f64>, unit: &str) -> Value {
    let value = value.map_or_else(
        || "—".to_string(),
        |value| format!("{:.1} {unit}", round(value)).replace('.', ","),
    );
    json!({"label": label, "value": value})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cpu_usage_requires_every_logical_sibling() {
        let cpu1 = LogicalCpu {
            group: 1,
            number: 0,
        };
        let cpu2 = LogicalCpu {
            group: 1,
            number: 1,
        };
        let siblings = [cpu1, cpu2];
        assert_eq!(
            sibling_mean(&siblings, &BTreeMap::from([(cpu1, Some(25.0))])),
            None
        );
        assert_eq!(
            sibling_mean(
                &siblings,
                &BTreeMap::from([(cpu1, Some(25.0)), (cpu2, Some(75.0))])
            ),
            Some(50.0)
        );
    }

    #[test]
    fn process_cpu_uses_elapsed_time_system_capacity_and_creation_time() {
        let before = ProcessTime {
            creation: 1,
            ticks: 10,
            observed: Instant::now(),
        };
        let after = ProcessTime {
            creation: 1,
            ticks: 20_000_010,
            observed: before.observed + Duration::from_secs(2),
        };
        assert_eq!(after.usage(before, 4), Some(25.0));
        assert_eq!(
            after.usage(
                ProcessTime {
                    creation: 2,
                    ..before
                },
                4
            ),
            None
        );
        assert_eq!(after.usage(before, 0), None);
    }
}
