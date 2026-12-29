use serde::Serialize;
#[derive(Serialize)]
pub struct Descriptor {
    pub id: &'static str,
    label: &'static str,
    group: &'static str,
    color: &'static str,
    bar: bool,
}
macro_rules! group {
    ($group:literal, $color:literal, $(($id:literal,$label:literal,$bar:literal)),+ $(,)?) => {
        &[$(Descriptor{id:$id,label:$label,group:$group,color:$color,bar:$bar}),+]
    }
}
// IDs are persisted in SQLite and consumed by old dashboards. Labels may change.
const GROUPS: &[&[Descriptor]] = &[
    group!(
        "CPU",
        "#70e3ba",
        ("cpu", "Загрузка CPU", true),
        ("cpu.model", "Модель CPU", false),
        ("cpu.cores", "По физическим ядрам", false),
        ("cpu.logical", "По логическим процессорам", false),
        ("cpu.peak", "Самое загруженное ядро", true),
        ("cpu.frequency", "Средняя частота", false)
    ),
    group!(
        "GPU",
        "#78cffe",
        ("gpu", "Загрузка GPU", true),
        ("gpu.model", "Модель GPU", false),
        ("gpu.temp", "Температура GPU", false),
        ("gpu.power", "Мощность GPU", false),
        ("gpu.total", "Всего видеопамяти", false),
        ("gpu.used", "Занято видеопамяти", true),
        ("gpu.free", "Свободно видеопамяти", true),
        ("gpu.percent", "Загрузка видеопамяти", true),
        ("gpu.encoder", "Видеокодировщик", true),
        ("gpu.decoder", "Видеодекодер", true)
    ),
    group!(
        "RAM",
        "#a9a3fa",
        ("ram", "Загрузка памяти", true),
        ("ram.installed", "Установлено памяти", false),
        ("ram.total", "Доступно системе", false),
        ("ram.used", "Занято памяти", true),
        ("ram.free", "Доступно приложениям", true)
    ),
    group!(
        "Storage",
        "#ffb888",
        ("disk.letter", "Системный том", false),
        ("disk.total", "Объём тома", false),
        ("disk.used", "Занято на томе", true),
        ("disk.free", "Свободно на томе", true),
        ("disk.percent", "Заполнение тома", true),
        ("disk.read", "Чтение диска", false),
        ("disk.write", "Запись диска", false),
        ("disk.active", "Активность диска", true)
    ),
    group!(
        "Network",
        "#e6d187",
        ("net.rx", "Приём данных", false),
        ("net.tx", "Отправка данных", false)
    ),
    group!(
        "Processes",
        "#f0a4cd",
        ("processes.cpu", "Топ процессов по CPU", false),
        ("processes.ram", "Топ процессов по RAM", false),
        ("process.watch", "Выбранный процесс", false),
        ("processes.count", "Количество процессов", false)
    ),
    group!(
        "Media",
        "#70e3ba",
        ("media.player", "Медиаплеер", false),
        ("media.mixer", "Микшер громкости", false),
    ),
    group!(
        "Discord",
        "#a9a3fa",
        ("discord.voice", "Discord · Голосовая панель", false),
    ),
];

pub fn all() -> impl Iterator<Item = &'static Descriptor> {
    GROUPS.iter().flat_map(|g| g.iter())
}

impl Descriptor {
    // One source of truth for the scheduler, layout validation and editor.
    pub fn intervals(&self) -> [u64; 3] {
        match self.id {
            "cpu.model" | "gpu.model" | "gpu.total" | "ram.installed" | "ram.total"
            | "disk.letter" | "disk.total" => [0; 3],
            _ => match self.group {
                "RAM" => [5000, 2000, 1000],
                "Storage" => [3000, 1000, 500],
                "Processes" => [5000, 3000, 1000],
                "Media" | "Discord" => [0; 3],
                _ => [2000, 1000, 500],
            },
        }
    }
    pub fn quick_add(&self) -> bool {
        matches!(
            self.id,
            "cpu"
                | "gpu"
                | "gpu.temp"
                | "gpu.used"
                | "ram"
                | "ram.used"
                | "disk.percent"
                | "disk.read"
                | "disk.write"
                | "net.rx"
                | "net.tx"
                | "processes.cpu"
                | "processes.ram"
                | "process.watch"
                | "media.player"
                | "media.mixer"
                | "discord.voice"
        )
    }

    pub fn wire(&self) -> serde_json::Value {
        let mut item = serde_json::to_value(self).expect("static descriptor");
        item["quickAdd"] = self.quick_add().into();
        if self.is_sensor() {
            item["intervals"] = serde_json::json!(self.intervals());
            item["chartable"] = (self.intervals()[1] != 0).into();
        }
        item
    }
    fn is_sensor(&self) -> bool {
        !matches!(self.group, "Media" | "Discord")
    }
}
pub fn sensor(id: &str) -> Option<&'static Descriptor> {
    all().find(|d| d.id == id && d.is_sensor())
}
#[test]
fn catalog_is_unique() {
    let keys = all()
        .map(|d| d.id)
        .collect::<std::collections::BTreeSet<_>>();
    assert_eq!(keys.len(), 38);
    assert_eq!(all().count(), 38);
    assert!(all().all(|d| d.label.chars().count() <= 32 && d.color.len() == 7));
}
