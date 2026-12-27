use crate::monitor::{sample_seconds, IntervalAverage, Values};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    mem::size_of,
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    ptr::{null, null_mut},
    sync::Arc,
    time::Instant,
};
use windows_sys::Win32::{
    Foundation::INVALID_HANDLE_VALUE,
    NetworkManagement::{
        IpHelper::{FreeMibTable, GetIfTable2, IF_TYPE_SOFTWARE_LOOPBACK, IF_TYPE_TUNNEL},
        Ndis::{IfOperStatusUp, MediaConnectStateDisconnected},
    },
    Storage::FileSystem::{
        CreateFileW, GetDiskFreeSpaceExW, GetVolumeNameForVolumeMountPointW, GetVolumePathNameW,
        FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
    },
    System::{
        Ioctl::{
            DISK_PERFORMANCE, IOCTL_DISK_PERFORMANCE, IOCTL_DISK_PERFORMANCE_OFF,
            VOLUME_DISK_EXTENTS,
        },
        Performance::{
            PdhAddEnglishCounterW, PdhCloseQuery, PdhCollectQueryData, PdhExpandWildCardPathW,
            PdhGetCounterInfoW, PdhGetFormattedCounterValue, PdhOpenQueryW, PdhRemoveCounter,
            PDH_COUNTER_INFO_W, PDH_CSTATUS_NEW_DATA, PDH_CSTATUS_VALID_DATA, PDH_FMT_COUNTERVALUE,
            PDH_FMT_DOUBLE, PDH_HCOUNTER, PDH_HQUERY, PDH_MORE_DATA,
        },
        SystemInformation::GetSystemWindowsDirectoryW,
        IO::DeviceIoControl,
    },
};

const MIB: f64 = (1_u64 << 20) as f64;
const GIB: f64 = (1_u64 << 30) as f64;
const RATE_UNIT: &str = "МиБ/с";
const NETWORK_IDS: [&str; 2] = ["net.rx", "net.tx"];
const DISK_IDS: [&str; 3] = ["disk.read", "disk.write", "disk.active"];
const CAPACITY_IDS: [&str; 4] = ["disk.total", "disk.used", "disk.free", "disk.percent"];

#[derive(Default)]
pub struct IoMetrics {
    network: Network,
    volume: Option<SystemVolume>,
    disk: Option<DiskSampler>,
}

impl IoMetrics {
    pub fn collect(
        &mut self,
        due: &BTreeSet<String>,
        active: &BTreeSet<String>,
        values: &mut Values,
    ) {
        self.network
            .retain(NETWORK_IDS.map(|id| active.contains(id)));
        let network_due = NETWORK_IDS.map(|id| due.contains(id));
        let rates = self.network.sample(network_due, NetworkSample::read);
        for ((id, rate), due) in NETWORK_IDS.into_iter().zip(rates).zip(network_due) {
            if due {
                values.insert(id.into(), metric(json!(rate), RATE_UNIT, None, None));
            }
        }

        let volume_due =
            due.contains("disk.letter") || CAPACITY_IDS.iter().any(|&id| due.contains(id));
        let disk_due = DISK_IDS.map(|id| due.contains(id));
        let disk_active = DISK_IDS.map(|id| active.contains(id));
        if !disk_active.contains(&true) {
            self.disk = None;
        } else if let Some(disk) = &mut self.disk {
            for (window, active) in disk.windows.iter_mut().zip(disk_active) {
                if !active {
                    *window = None;
                }
            }
        }
        if (volume_due || disk_due.contains(&true)) && self.volume.is_none() {
            self.volume = SystemVolume::read();
        }
        let volume = self.volume.as_ref();
        if volume_due {
            collect_capacity(volume, due, values);
        }
        if disk_due.contains(&true) {
            if self.disk.is_none() {
                self.disk = volume.map(DiskSampler::open);
            }
            collect_disk_activity(self.disk.as_mut(), disk_due, values);
        }
    }
}

fn metric(value: Value, unit: &str, percent: Option<f64>, detail: Option<&str>) -> Value {
    let mut metric = json!({ "value": value, "unit": unit });
    if let Some(percent) = percent {
        metric["percent"] = json!(percent);
    }
    if let Some(detail) = detail {
        metric["detail"] = json!(detail);
    }
    metric
}

#[derive(Default)]
struct Network {
    previous: [Option<Arc<NetworkSample>>; 2],
}

impl Network {
    fn retain(&mut self, active: [bool; 2]) {
        for (sample, active) in self.previous.iter_mut().zip(active) {
            if !active {
                *sample = None;
            }
        }
    }

    fn sample(
        &mut self,
        due: [bool; 2],
        read: impl FnOnce() -> Option<NetworkSample>,
    ) -> [Option<f64>; 2] {
        if !due.contains(&true) {
            return [None; 2];
        }
        let current = read().map(Arc::new);
        std::array::from_fn(|direction| {
            if !due[direction] {
                return None;
            }
            let previous = std::mem::replace(&mut self.previous[direction], current.clone());
            current.as_ref()?.rate(previous.as_ref()?, direction)
        })
    }
}

struct NetworkSample {
    time: Instant,
    interfaces: BTreeMap<u64, [u64; 2]>,
}

impl NetworkSample {
    fn read() -> Option<Self> {
        let mut table = null_mut();
        if unsafe { GetIfTable2(&mut table) } != 0 || table.is_null() {
            return None;
        }
        let time = Instant::now();
        // The API allocates NumEntries rows after the table header.
        let rows = unsafe {
            std::slice::from_raw_parts((*table).Table.as_ptr(), (*table).NumEntries as usize)
        };
        let mut interfaces = BTreeMap::new();
        for row in rows {
            const HARDWARE: u8 = 1 << 0;
            const FILTER: u8 = 1 << 1;
            const NOT_MEDIA_CONNECTED: u8 = 1 << 4;
            let flags = row.InterfaceAndOperStatusFlags._bitfield;
            if flags & (HARDWARE | FILTER | NOT_MEDIA_CONNECTED) == HARDWARE
                && row.OperStatus == IfOperStatusUp
                && row.MediaConnectState != MediaConnectStateDisconnected
                && !matches!(row.Type, IF_TYPE_SOFTWARE_LOOPBACK | IF_TYPE_TUNNEL)
            {
                interfaces.insert(
                    unsafe { row.InterfaceLuid.Value },
                    [row.InOctets, row.OutOctets],
                );
            }
        }
        unsafe { FreeMibTable(table.cast()) };
        Some(Self { time, interfaces })
    }

    fn rate(&self, previous: &Self, direction: usize) -> Option<f64> {
        let elapsed = self
            .time
            .saturating_duration_since(previous.time)
            .as_secs_f64();
        if elapsed == 0.0 {
            return None;
        }
        let mut total = None;
        for (id, counters) in &self.interfaces {
            let delta = previous
                .interfaces
                .get(id)
                .and_then(|old| counters[direction].checked_sub(old[direction]));
            if let Some(delta) = delta {
                *total.get_or_insert(0.0) += delta as f64;
            }
        }
        total.map(|bytes| bytes / elapsed / MIB)
    }
}

struct SystemVolume {
    root: Vec<u16>,
    name: String,
}

impl SystemVolume {
    fn read() -> Option<Self> {
        let mut system = vec![0; 32768];
        let length =
            unsafe { GetSystemWindowsDirectoryW(system.as_mut_ptr(), system.len() as u32) };
        if length == 0 || length as usize >= system.len() {
            return None;
        }
        let mut root = vec![0; system.len()];
        if unsafe { GetVolumePathNameW(system.as_ptr(), root.as_mut_ptr(), root.len() as u32) } == 0
        {
            return None;
        }
        let len = root.iter().position(|&ch| ch == 0)?;
        let name = String::from_utf16(&root[..len])
            .ok()?
            .trim_end_matches('\\')
            .to_owned();
        root.truncate(len + 1);
        Some(Self { root, name })
    }

    fn capacity(&self) -> Option<(u64, u64)> {
        let mut available = 0;
        let mut total = 0;
        // Pair the caller's available bytes with the caller-visible total under quotas.
        let ok = unsafe {
            GetDiskFreeSpaceExW(self.root.as_ptr(), &mut available, &mut total, null_mut())
        };
        (ok != 0 && total > 0 && available <= total).then_some((total, available))
    }

    fn device(&self) -> Option<DiskDevice> {
        let mut name = [0_u16; 64];
        if unsafe {
            GetVolumeNameForVolumeMountPointW(
                self.root.as_ptr(),
                name.as_mut_ptr(),
                name.len() as u32,
            )
        } == 0
        {
            return None;
        }
        let end = name.iter().position(|&ch| ch == 0)?;
        // Opening the volume by GUID requires removing the trailing backslash.
        if end == 0 || name[end - 1] != u16::from(b'\\') {
            return None;
        }
        name[end - 1] = 0;
        DiskDevice::open(&name, format!("Том {}", self.name))
    }
}

fn collect_capacity(volume: Option<&SystemVolume>, wanted: &BTreeSet<String>, values: &mut Values) {
    let name = volume.map(|volume| volume.name.as_str());
    if wanted.contains("disk.letter") {
        values.insert("disk.letter".into(), metric(json!(name), "", None, None));
    }
    if !CAPACITY_IDS.iter().any(|&id| wanted.contains(id)) {
        return;
    }
    let capacity = volume.and_then(SystemVolume::capacity);
    let total = capacity.map(|(total, _)| total as f64 / GIB);
    let used = capacity.map(|(total, free)| (total - free) as f64 / GIB);
    let free = capacity.map(|(_, free)| free as f64 / GIB);
    let used_percent = capacity.map(|(total, free)| (total - free) as f64 / total as f64 * 100.0);
    for (id, value, unit, percent, detail) in [
        ("disk.total", json!(total), "ГиБ", None, name),
        ("disk.used", json!(used), "ГиБ", used_percent, name),
        (
            "disk.free",
            json!(free),
            "ГиБ",
            used_percent.map(|p| 100.0 - p),
            name,
        ),
        ("disk.percent", json!(used_percent), "%", used_percent, name),
    ] {
        if wanted.contains(id) {
            values.insert(id.into(), metric(value, unit, percent, detail));
        }
    }
}

struct DiskSampler {
    physical: Option<DiskDevice>,
    volume: Option<DiskDevice>,
    pdh: Option<DiskQuery>,
    pdh_previous: Option<Instant>,
    windows: [Option<[IntervalAverage; 4]>; 3],
}

type DiskReading<'a> = (Option<f64>, Option<&'a str>);

struct DiskSample<'a> {
    values: [Option<f64>; 3],
    elapsed: f64,
    label: &'a str,
}

impl DiskSampler {
    fn open(volume: &SystemVolume) -> Self {
        let volume_device = volume.device();
        let physical = volume_device
            .as_ref()
            .and_then(DiskDevice::disk_number)
            .and_then(|number| {
                let name: Vec<u16> = format!(r"\\.\PhysicalDrive{number}")
                    .encode_utf16()
                    .chain([0])
                    .collect();
                DiskDevice::open(&name, format!("Диск {number} · {}", volume.name))
            });
        Self {
            physical,
            volume: volume_device,
            pdh: DiskQuery::open(volume),
            pdh_previous: None,
            windows: Default::default(),
        }
    }

    fn sample(&mut self, due: [bool; 3]) -> [DiskReading<'_>; 3] {
        let physical = self.physical.as_mut().map(DiskDevice::sample);
        let volume = self.volume.as_mut().map(DiskDevice::sample);
        let pdh_time = self
            .pdh
            .as_ref()
            .filter(|pdh| unsafe { PdhCollectQueryData(pdh.query) } == 0)
            .map(|_| Instant::now());
        let elapsed = sample_seconds(&mut self.pdh_previous, pdh_time);
        let pdh_physical = self.pdh.as_ref().and_then(|pdh| pdh.physical.as_ref());
        let pdh_logical = self.pdh.as_ref().map(|pdh| &pdh.logical);
        let needed: [bool; 3] = std::array::from_fn(|index| self.windows[index].is_some());
        let sources = [
            pdh_physical.map(|source| source.sample(elapsed, needed)),
            physical,
            pdh_logical.map(|source| source.sample(elapsed, needed)),
            volume,
        ];
        std::array::from_fn(|index| {
            disk_average(&mut self.windows[index], &sources, index, due[index])
        })
    }
}

fn disk_average<'a>(
    window: &mut Option<[IntervalAverage; 4]>,
    sources: &[Option<DiskSample<'a>>; 4],
    index: usize,
    due: bool,
) -> DiskReading<'a> {
    if let Some(averages) = window {
        for (average, source) in averages.iter_mut().zip(sources) {
            let (sample, elapsed) = source
                .as_ref()
                .map_or((None, 0.0), |source| (source.values[index], source.elapsed));
            average.record(sample, elapsed);
        }
    }
    if !due {
        return (None, None);
    }
    // Choose one source with data covering the whole interval.
    let averages = window.replace(Default::default()).unwrap_or_default();
    let mut detail = None;
    for (average, source) in averages.into_iter().zip(sources) {
        if let Some(source) = source {
            if let Some(value) = average.value() {
                return (Some(value), Some(source.label));
            }
            detail.get_or_insert(source.label);
        }
    }
    (None, detail)
}

struct DiskDevice {
    handle: OwnedHandle,
    label: String,
    previous: Option<DISK_PERFORMANCE>,
    enabled: bool,
}

impl DiskDevice {
    fn open(name: &[u16], label: String) -> Option<Self> {
        let handle = unsafe {
            CreateFileW(
                name.as_ptr(),
                0,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                null(),
                OPEN_EXISTING,
                0,
                null_mut(),
            )
        };
        if handle == INVALID_HANDLE_VALUE {
            return None;
        }
        Some(Self {
            handle: unsafe { OwnedHandle::from_raw_handle(handle) },
            label,
            previous: None,
            enabled: false,
        })
    }

    fn disk_number(&self) -> Option<u32> {
        const IOCTL_VOLUME_GET_VOLUME_DISK_EXTENTS: u32 = 0x0056_0000;
        let mut extents = VOLUME_DISK_EXTENTS::default();
        let mut bytes = 0;
        let size = size_of::<VOLUME_DISK_EXTENTS>() as u32;
        let ok = unsafe {
            DeviceIoControl(
                self.handle.as_raw_handle(),
                IOCTL_VOLUME_GET_VOLUME_DISK_EXTENTS,
                null(),
                0,
                (&mut extents as *mut VOLUME_DISK_EXTENTS).cast(),
                size,
                &mut bytes,
                null_mut(),
            )
        };
        (ok != 0 && bytes == size && extents.NumberOfDiskExtents == 1)
            .then_some(extents.Extents[0].DiskNumber)
    }

    fn sample(&mut self) -> DiskSample<'_> {
        let mut current = DISK_PERFORMANCE::default();
        let mut bytes = 0;
        let size = size_of::<DISK_PERFORMANCE>() as u32;
        let ok = unsafe {
            DeviceIoControl(
                self.handle.as_raw_handle(),
                IOCTL_DISK_PERFORMANCE,
                null(),
                0,
                (&mut current as *mut DISK_PERFORMANCE).cast(),
                size,
                &mut bytes,
                null_mut(),
            )
        };
        if ok != 0 {
            // Retain one enable reference for the whole sampling interval.
            if self.enabled {
                self.release_reference();
            }
            self.enabled = true;
        }
        let previous = self.previous.take();
        self.previous = (ok != 0 && bytes == size && current.QueryTime > 0).then_some(current);
        let (elapsed, values) = self
            .previous
            .zip(previous)
            .map_or((0.0, [None; 3]), |(now, previous)| {
                disk_rates(now, previous)
            });
        DiskSample {
            elapsed,
            values,
            label: &self.label,
        }
    }

    fn release_reference(&self) {
        let mut bytes = 0;
        unsafe {
            DeviceIoControl(
                self.handle.as_raw_handle(),
                IOCTL_DISK_PERFORMANCE_OFF,
                null(),
                0,
                null_mut(),
                0,
                &mut bytes,
                null_mut(),
            )
        };
    }
}

impl Drop for DiskDevice {
    fn drop(&mut self) {
        if self.enabled {
            self.release_reference();
        }
    }
}

fn disk_rates(current: DISK_PERFORMANCE, previous: DISK_PERFORMANCE) -> (f64, [Option<f64>; 3]) {
    let Some(elapsed_ticks) = current
        .QueryTime
        .checked_sub(previous.QueryTime)
        .filter(|&ticks| ticks > 0)
    else {
        return (0.0, [None; 3]);
    };
    let delta = |now: i64, old: i64| {
        now.checked_sub(old)
            .filter(|&value| value >= 0)
            .map(|value| value as f64)
    };
    let elapsed = elapsed_ticks as f64 / 10_000_000.0;
    (
        elapsed,
        [
            delta(current.BytesRead, previous.BytesRead).map(|bytes| bytes / elapsed),
            delta(current.BytesWritten, previous.BytesWritten).map(|bytes| bytes / elapsed),
            delta(current.IdleTime, previous.IdleTime)
                .map(|idle| idle / elapsed_ticks as f64 * 100.0),
        ],
    )
}

struct DiskQuery {
    query: PDH_HQUERY,
    physical: Option<DiskSource>,
    logical: DiskSource,
}

struct DiskSource {
    counters: [PDH_HCOUNTER; 3],
    label: String,
}

impl DiskQuery {
    fn open(volume: &SystemVolume) -> Option<Self> {
        let mut query = null_mut();
        if unsafe { PdhOpenQueryW(null(), 0, &mut query) } != 0 {
            return None;
        }
        let physical = physical_instance(query, &volume.name).map(|instance| {
            DiskSource::add(query, "PhysicalDisk", &instance, format!("Диск {instance}"))
        });
        let logical = DiskSource::add(
            query,
            "LogicalDisk",
            &volume.name,
            format!("Том {}", volume.name),
        );
        Some(Self {
            query,
            physical,
            logical,
        })
    }
}

impl Drop for DiskQuery {
    fn drop(&mut self) {
        unsafe { PdhCloseQuery(self.query) };
    }
}

impl DiskSource {
    fn add(query: PDH_HQUERY, object: &str, instance: &str, label: String) -> Self {
        let counters = ["Disk Read Bytes/sec", "Disk Write Bytes/sec", "% Idle Time"].map(|name| {
            add_counter(query, &format!(r"\{object}({instance})\{name}")).unwrap_or(null_mut())
        });
        Self { counters, label }
    }

    fn value(&self, index: usize) -> Option<f64> {
        let counter = self.counters[index];
        if counter.is_null() {
            return None;
        }
        let mut value = PDH_FMT_COUNTERVALUE::default();
        let status =
            unsafe { PdhGetFormattedCounterValue(counter, PDH_FMT_DOUBLE, null_mut(), &mut value) };
        if status != 0 || !matches!(value.CStatus, PDH_CSTATUS_NEW_DATA | PDH_CSTATUS_VALID_DATA) {
            return None;
        }
        let value = unsafe { value.Anonymous.doubleValue };
        (value.is_finite() && value >= 0.0).then_some(value)
    }

    fn sample(&self, elapsed: f64, needed: [bool; 3]) -> DiskSample<'_> {
        DiskSample {
            elapsed,
            values: std::array::from_fn(|index| {
                (needed[index] && elapsed > 0.0)
                    .then(|| self.value(index))
                    .flatten()
            }),
            label: &self.label,
        }
    }
}

fn collect_disk_activity(disk: Option<&mut DiskSampler>, due: [bool; 3], values: &mut Values) {
    let readings = disk.map_or([(None, None); 3], |disk| disk.sample(due));
    for (index, (id, (value, detail))) in DISK_IDS.into_iter().zip(readings).enumerate() {
        if !due[index] {
            continue;
        }
        let rendered = if id == "disk.active" {
            let busy = value.map(|idle| (100.0 - idle).clamp(0.0, 100.0));
            metric(json!(busy), "%", busy, detail)
        } else {
            metric(json!(value.map(|rate| rate / MIB)), RATE_UNIT, None, detail)
        };
        values.insert(id.into(), rendered);
    }
}

fn add_counter(query: PDH_HQUERY, path: &str) -> Option<PDH_HCOUNTER> {
    let path: Vec<u16> = path.encode_utf16().chain([0]).collect();
    let mut counter = null_mut();
    let status = unsafe { PdhAddEnglishCounterW(query, path.as_ptr(), 0, &mut counter) };
    (status == 0).then_some(counter)
}

fn physical_instance(query: PDH_HQUERY, volume: &str) -> Option<String> {
    let counter = add_counter(query, r"\PhysicalDisk(*)\% Idle Time")?;
    let paths = expand_counter_paths(counter);
    unsafe { PdhRemoveCounter(counter) };
    let paths = paths?;
    let mut instances = paths
        .iter()
        .filter_map(|path| instance_for_volume(path, volume));
    let instance = instances.next()?;
    instances.next().is_none().then(|| instance.to_owned())
}

fn expand_counter_paths(counter: PDH_HCOUNTER) -> Option<Vec<String>> {
    let mut bytes = 0;
    if unsafe { PdhGetCounterInfoW(counter, false, &mut bytes, null_mut()) } != PDH_MORE_DATA {
        return None;
    }
    let mut buffer = vec![0_usize; (bytes as usize).div_ceil(size_of::<usize>())];
    let info = buffer.as_mut_ptr().cast::<PDH_COUNTER_INFO_W>();
    if unsafe { PdhGetCounterInfoW(counter, false, &mut bytes, info) } != 0 {
        return None;
    }
    let path = unsafe { (*info).szFullPath };
    let mut length = 0;
    if unsafe { PdhExpandWildCardPathW(null(), path, null_mut(), &mut length, 0) } != PDH_MORE_DATA
    {
        return None;
    }
    let mut expanded = vec![0_u16; length as usize];
    if unsafe { PdhExpandWildCardPathW(null(), path, expanded.as_mut_ptr(), &mut length, 0) } != 0 {
        return None;
    }
    Some(
        expanded
            .split(|&ch| ch == 0)
            .take_while(|path| !path.is_empty())
            .map(String::from_utf16_lossy)
            .collect(),
    )
}

fn instance_for_volume<'a>(path: &'a str, volume: &str) -> Option<&'a str> {
    let (object, _) = path.rsplit_once('\\')?;
    let (_, instance) = object.rsplit_once('(')?;
    let instance = instance.strip_suffix(')')?;
    let mut parts = instance.split_ascii_whitespace();
    parts.next()?.parse::<u32>().ok()?;
    parts
        .any(|part| part.eq_ignore_ascii_case(volume))
        .then_some(instance)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn rates_use_elapsed_time_and_only_matched_interfaces_with_valid_deltas() {
        let time = Instant::now();
        let previous = NetworkSample {
            time,
            interfaces: [(1, [100, 200]), (2, [80, 50]), (3, [20, 15])].into(),
        };
        let current = NetworkSample {
            time: time + Duration::from_millis(500),
            interfaces: [
                (1, [100 + (1 << 20), 200]),
                (2, [40, 50 + (1 << 19)]),
                (4, [5 << 20, 6 << 20]),
            ]
            .into(),
        };
        assert_eq!(current.rate(&previous, 0), Some(2.0));
        assert_eq!(current.rate(&previous, 1), Some(1.0));
        assert_eq!(previous.rate(&previous, 0), None);
        assert_eq!(
            NetworkSample {
                time: current.time,
                interfaces: BTreeMap::new()
            }
            .rate(&previous, 1),
            None
        );
    }

    #[test]
    fn network_directions_keep_independent_baselines_and_share_due_reads() {
        let start = Instant::now();
        let mut network = Network::default();
        let mut reads = 0;
        let mut sample = |ms: u64, rx: u64, tx: u64| {
            reads += 1;
            Some(NetworkSample {
                time: start + Duration::from_millis(ms),
                interfaces: [(1, [rx * (1 << 20), tx * (1 << 20)])].into(),
            })
        };
        assert_eq!(
            network.sample([true, true], || sample(0, 0, 0)),
            [None, None]
        );
        for step in 1..4 {
            assert_eq!(
                network.sample([true, false], || sample(step * 500, step, 8)),
                [Some(2.0), None]
            );
        }
        assert_eq!(
            network.sample([true, true], || sample(2000, 4, 10)),
            [Some(2.0), Some(5.0)]
        );
        network.retain([true, false]);
        assert_eq!(
            network.sample([false, false], || panic!("nothing due")),
            [None, None]
        );
        assert_eq!(
            network.sample([true, true], || sample(2500, 5, 12)),
            [Some(2.0), None]
        );
        assert_eq!(reads, 6);
    }

    #[test]
    fn disk_windows_use_elapsed_time_and_emit_only_at_their_own_deadline() {
        let mut windows = [None; 3];
        let mut sample = |due: [bool; 3], elapsed, values| {
            let sources = [
                Some(DiskSample {
                    values,
                    elapsed,
                    label: "physical",
                }),
                None,
                None,
                None,
            ];
            std::array::from_fn::<_, 3, _>(|index| {
                disk_average(&mut windows[index], &sources, index, due[index]).0
            })
        };
        assert_eq!(sample([true; 3], 0.0, [None; 3]), [None; 3]);
        assert_eq!(
            sample([true, false, false], 0.5, [Some(4.0), Some(8.0), Some(0.0)]),
            [Some(4.0), None, None]
        );
        assert_eq!(
            sample([true, true, true], 1.5, [Some(8.0), Some(4.0), Some(80.0)]),
            [Some(8.0), Some(5.0), Some(60.0)]
        );
    }

    #[test]
    fn disk_windows_fall_back_to_a_complete_source_and_prime_after_pause() {
        let mut window = None;
        let sample = |window: &mut _, due, physical, logical| {
            let sources = [
                Some(DiskSample {
                    values: [physical, None, None],
                    elapsed: 1.0,
                    label: "physical",
                }),
                None,
                Some(DiskSample {
                    values: [logical, None, None],
                    elapsed: 1.0,
                    label: "logical",
                }),
                None,
            ];
            disk_average(window, &sources, 0, due)
        };
        assert_eq!(
            sample(&mut window, true, None, None),
            (None, Some("physical"))
        );
        sample(&mut window, false, None, Some(10.0));
        assert_eq!(
            sample(&mut window, true, Some(100.0), Some(30.0)),
            (Some(20.0), Some("logical"))
        );
        sample(&mut window, false, None, Some(10.0));
        assert_eq!(
            sample(&mut window, true, Some(100.0), None),
            (None, Some("physical"))
        );
        sample(&mut window, false, Some(100.0), None);
        window = None;
        assert_eq!(
            sample(&mut window, true, Some(50.0), None),
            (None, Some("physical"))
        );
        assert_eq!(
            sample(&mut window, true, Some(30.0), None),
            (Some(30.0), Some("physical"))
        );
    }

    #[test]
    fn physical_disk_matches_the_whole_drive_name_in_localized_paths() {
        assert_eq!(
            instance_for_volume(r"\Физический диск(1 D: C:)\% простоя", "c:"),
            Some("1 D: C:")
        );
        assert_eq!(
            instance_for_volume(r"\PhysicalDisk(0 XC:)\% Idle Time", "C:"),
            None
        );
        assert_eq!(
            instance_for_volume(r"\PhysicalDisk(_Total)\% Idle Time", "C:"),
            None
        );
    }

    #[test]
    fn unavailable_sources_emit_null_only_for_requested_metrics() {
        let mut values = Values::new();
        let wanted = ["disk.free".to_owned(), "disk.read".to_owned()].into();
        collect_capacity(None, &wanted, &mut values);
        collect_disk_activity(None, [true, false, false], &mut values);
        assert_eq!(values.len(), 2);
        assert_eq!(values["disk.free"], json!({ "value": null, "unit": "ГиБ" }));
        assert_eq!(
            values["disk.read"],
            json!({ "value": null, "unit": "МиБ/с" })
        );
    }
}
