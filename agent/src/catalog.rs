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
];

pub fn all() -> impl Iterator<Item = &'static Descriptor> {
    GROUPS.iter().flat_map(|g| g.iter())
}
#[test]
fn catalog_is_unique() {
    let keys = all()
        .map(|d| d.id)
        .collect::<std::collections::BTreeSet<_>>();
    assert_eq!(keys.len(), 35);
    assert_eq!(all().count(), 35);
    assert!(all().all(|d| d.label.chars().count() <= 32 && d.color.len() == 7));
}
