// NVML is provided by the NVIDIA display driver. Keep the library local to the
// sampling thread; the editor and WebSocket tasks never call driver functions.
use crate::monitor::Values;
use serde_json::json;
use std::{
    cell::OnceCell,
    collections::BTreeSet,
    ffi::{c_char, c_void},
    ptr::null_mut,
};
use windows_sys::Win32::{
    Foundation::{FreeLibrary, HMODULE},
    System::LibraryLoader::{GetProcAddress, LoadLibraryExW, LOAD_LIBRARY_SEARCH_SYSTEM32},
};

type Device = *mut c_void;
type Query = unsafe extern "C" fn(Device, *mut u32) -> i32;
type Video = unsafe extern "C" fn(Device, *mut u32, *mut u32) -> i32;
type Thermal = unsafe extern "C" fn(Device, u32, *mut u32) -> i32;
type Init = unsafe extern "C" fn() -> i32;
type First = unsafe extern "C" fn(u32, *mut Device) -> i32;
type Model = unsafe extern "C" fn(Device, *mut c_char, u32) -> i32;
type ReadUtil = unsafe extern "C" fn(Device, *mut Util) -> i32;
type ReadMem = unsafe extern "C" fn(Device, *mut Memory) -> i32;
#[repr(C)]
#[derive(Default)]
struct Memory {
    total: u64,
    free: u64,
    used: u64,
}
#[repr(C)]
#[derive(Default)]
struct Util {
    gpu: u32,
    memory: u32,
}

struct Library(HMODULE);
impl Drop for Library {
    fn drop(&mut self) {
        unsafe {
            FreeLibrary(self.0);
        }
    }
}
// All symbol signatures are taken from NVIDIA's nvml.h. In particular,
// nvmlDeviceGetMemoryInfo has the v1 three-u64 layout, not the v2 ABI.
macro_rules! symbol {
    ($module:expr, $name:literal, $ty:ty) => {
        GetProcAddress($module.0, concat!($name, "\0").as_ptr())
            .map(|f| std::mem::transmute::<unsafe extern "system" fn() -> isize, $ty>(f))
    };
}
struct Nvml {
    _library: Library,
    device: Device,
    shutdown: Init,
    model_query: Option<Model>,
    model: OnceCell<Option<String>>,
    memory: Option<ReadMem>,
    util: Option<ReadUtil>,
    power: Option<Query>,
    temperature: Option<Thermal>,
    encoder: Option<Video>,
    decoder: Option<Video>,
}
impl Drop for Nvml {
    fn drop(&mut self) {
        unsafe {
            (self.shutdown)();
        }
    }
}
impl Nvml {
    fn load() -> Option<Self> {
        unsafe {
            let handle = LoadLibraryExW(
                windows_sys::core::w!("nvml.dll"),
                null_mut(),
                LOAD_LIBRARY_SEARCH_SYSTEM32,
            );
            if handle.is_null() {
                return None;
            }
            let lib = Library(handle);
            let init = symbol!(lib, "nvmlInit_v2", Init)?;
            let shutdown = symbol!(lib, "nvmlShutdown", Init)?;
            let first = symbol!(lib, "nvmlDeviceGetHandleByIndex_v2", First)?;
            if init() != 0 {
                return None;
            }
            let mut device = null_mut();
            if first(0, &mut device) != 0 || device.is_null() {
                shutdown();
                return None;
            }
            Some(Self {
                device,
                shutdown,
                model_query: symbol!(lib, "nvmlDeviceGetName", Model),
                model: OnceCell::new(),
                memory: symbol!(lib, "nvmlDeviceGetMemoryInfo", ReadMem),
                util: symbol!(lib, "nvmlDeviceGetUtilizationRates", ReadUtil),
                power: symbol!(lib, "nvmlDeviceGetPowerUsage", Query),
                temperature: symbol!(lib, "nvmlDeviceGetTemperature", Thermal),
                encoder: symbol!(lib, "nvmlDeviceGetEncoderUtilization", Video),
                decoder: symbol!(lib, "nvmlDeviceGetDecoderUtilization", Video),
                _library: lib,
            })
        }
    }

    fn model(&self) -> Option<&str> {
        self.model
            .get_or_init(|| {
                let query = self.model_query?;
                let mut name = [0u8; 128];
                let status =
                    unsafe { query(self.device, name.as_mut_ptr().cast(), name.len() as u32) };
                (status == 0).then(|| {
                    String::from_utf8_lossy(name.split(|&b| b == 0).next().unwrap_or_default())
                        .into_owned()
                })
            })
            .as_deref()
    }

    fn read(&self, wanted: &BTreeSet<String>, v: &mut Values) {
        if wanted.contains("gpu.model") {
            if let Some(name) = self.model() {
                v.insert("gpu.model".into(), json!({"value":name,"unit":""}));
            }
        }
        let dev = self.device;
        let mut mem = Memory::default();
        // Device and all function pointers remain valid until Nvml::drop.
        unsafe {
            if ["gpu.total", "gpu.used", "gpu.free", "gpu.percent"]
                .iter()
                .any(|id| wanted.contains(*id))
                && self.memory.is_some_and(|f| f(dev, &mut mem) == 0)
                && mem.total > 0
            {
                for (id, bytes) in [
                    ("gpu.total", mem.total),
                    ("gpu.used", mem.used),
                    ("gpu.free", mem.free),
                ] {
                    if wanted.contains(id) {
                        v.insert(id.into(),json!({"value":bytes as f64/1073741824.0,"unit":"ГиБ","percent":(100.0*bytes as f64 / mem.total as f64).min(100.)}));
                    }
                }
                if wanted.contains("gpu.percent") {
                    let pct = (100.0 * mem.used as f64 / mem.total as f64).min(100.);
                    v.insert(
                        "gpu.percent".into(),
                        json!({"value":pct,"unit":"%","percent":pct}),
                    );
                }
            }
            let mut util = Util::default();
            if wanted.contains("gpu")
                && self.util.is_some_and(|f| f(dev, &mut util) == 0)
                && util.gpu <= 100
            {
                v.insert("gpu".into(),json!({"value":util.gpu,"unit":"%","percent":util.gpu,"detail":self.model().unwrap_or("NVIDIA")}));
            }
            let mut n = 0;
            if wanted.contains("gpu.temp")
                && self.temperature.is_some_and(|f| f(dev, 0, &mut n) == 0)
            {
                v.insert("gpu.temp".into(), json!({"value":n,"unit":"°C"}));
            }
            if wanted.contains("gpu.power") && self.power.is_some_and(|f| f(dev, &mut n) == 0) {
                v.insert(
                    "gpu.power".into(),
                    json!({"value":n as f64/1000.0,"unit":"Вт"}),
                );
            }
            for (id, f) in [("gpu.encoder", self.encoder), ("gpu.decoder", self.decoder)] {
                let mut period = 0;
                if wanted.contains(id)
                    && f.is_some_and(|read| read(dev, &mut n, &mut period) == 0)
                    && n <= 100
                {
                    v.insert(id.into(), json!({"value":n,"unit":"%","percent":n}));
                }
            }
        }
    }
}

#[derive(Default)]
pub struct Gpu {
    driver: Option<Nvml>,
    attempted: bool,
}
impl Gpu {
    pub fn collect(
        &mut self,
        due: &BTreeSet<String>,
        active: &BTreeSet<String>,
        values: &mut Values,
    ) {
        if !active.iter().any(|id| is_gpu(id)) {
            *self = Self::default();
            return;
        }
        let mut keys = due.iter().filter(|id| is_gpu(id)).peekable();
        if keys.peek().is_none() {
            return;
        }
        if !self.attempted {
            self.driver = Nvml::load();
            self.attempted = true;
        }
        if let Some(driver) = &self.driver {
            driver.read(due, values);
        }
        for key in keys {
            values.entry(key.clone()).or_insert_with(||json!({"value":null,"unit":"","detail":if self.driver.is_some(){"Датчик недоступен"}else{"Нет устройства NVIDIA или NVML"}}));
        }
    }
}

fn is_gpu(id: &str) -> bool {
    id == "gpu" || id.starts_with("gpu.")
}
