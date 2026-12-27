import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Icon, metricIcon } from './icons';
import {
  defaultMonitoring, formatMetricNumber, hiddenPolicies, isMonitoringInterval, metricGroupLabel, minimumInterval,
  monitoringInterval, monitoringModes, monitoringProfiles, monitoringRule, normalizeMonitoring,
  type MetricDescriptor, type Monitoring, type MonitoringRule,
} from './model';
import './monitoring-dialog.css';

const profiles = {
  eco: { label: 'Экономный', description: 'Реже проверяет показатели и снижает нагрузку на ПК.' },
  standard: { label: 'Стандартный', description: 'Поддерживает баланс между частотой обновлений и нагрузкой.' },
  fast: { label: 'Быстрый', description: 'Чаще проверяет динамические показатели.' },
  custom: { label: 'Свой', description: 'Интервалы стандартного профиля можно переопределить для каждого показателя.' },
};

const hiddenLabels = {
  hybrid: 'Только «Всегда»',
  pause: 'Приостановить всё',
  continue: 'Продолжать сбор',
};

const modes = { visible: 'На экране', always: 'Всегда', off: 'Выкл.' };

function intervalText(milliseconds: number): string {
  return milliseconds ? `${formatMetricNumber(milliseconds / 1000)} с` : 'По запросу';
}

export function MonitoringDialog({ catalog, initial, published, onApply, onClose }: {
  catalog: MetricDescriptor[]; initial: Monitoring; published: Monitoring;
  onApply: (before: Monitoring, value?: Monitoring) => void; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const original = useRef(initial);
  const [value, setValue] = useState(initial);
  const [minutes, setMinutes] = useState(String(initial.minutes));
  const [intervalTextById, setIntervalTextById] = useState<Record<string, string>>({});
  const [query, setQuery] = useState('');
  const custom = value.profile === 'custom';
  const validMinutes = Number.isInteger(Number(minutes)) && Number(minutes) >= 1 && Number(minutes) <= 60;
  const invalidIntervals = custom && catalog.some(metric => {
    const text = Object.hasOwn(intervalTextById, metric.id) && intervalTextById[metric.id];
    return !!text && !isMonitoringInterval(metric.id, Number(text) * 1000);
  });

  useEffect(() => { dialog.current?.showModal(); }, []);

  function updateRule(id: string, edit: Partial<MonitoringRule>) {
    setValue(previous => ({
      ...previous, rules: { ...previous.rules, [id]: { ...monitoringRule(previous, id), ...edit } },
    }));
  }

  const groups = new Map<string, MetricDescriptor[]>();
  const terms = query.trim().toLocaleLowerCase('ru-RU').split(/\s+/);
  for (const metric of catalog) {
    const group = metricGroupLabel(metric.group);
    const text = `${metric.label} ${metric.id} ${group}`.toLocaleLowerCase('ru-RU');
    if (!terms.every(term => text.includes(term))) continue;
    const options = groups.get(group);
    if (options) options.push(metric);
    else groups.set(group, [metric]);
  }

  return <dialog className="monitor-dialog" ref={dialog} onClose={onClose} aria-labelledby="monitor-title">
    <form className="monitor-form" onSubmit={event => {
      event.preventDefault();
      if (!validMinutes || invalidIntervals) return;
      onApply(original.current, normalizeMonitoring({ ...value, minutes: Number(minutes) }));
      dialog.current?.close();
    }}>
      <header className="monitor-header">
        <span className="dialog-icon"><Icon name="activity" size={23} /></span>
        <div>
          <h2 id="monitor-title">Сбор данных</h2>
          <p>Активный профиль — {profiles[published.profile].label.toLocaleLowerCase('ru-RU')} · {published.minutes} мин истории</p>
        </div>
        <button type="button" className="icon-button" aria-label="Закрыть" onClick={() => dialog.current?.close()}><Icon name="close" /></button>
      </header>
      <div className="monitor-content">
        <fieldset className="monitor-profiles">
          <legend>Профиль обновления</legend>
          <div className="monitor-profile-options">
            {monitoringProfiles.map(profile => <label key={profile}>
              <input type="radio" name="profile" value={profile} checked={value.profile === profile}
                onChange={() => setValue({ ...value, profile })} />
              <span>{profiles[profile].label}</span>
            </label>)}
          </div>
          <p className="field-hint">{profiles[value.profile].description}</p>
        </fieldset>

        <div className="monitor-policies">
          <label className="monitor-field">Окно графиков, мин
            <input type="number" min={1} max={60} step={1} required value={minutes} aria-invalid={!validMinutes}
              onChange={event => setMinutes(event.currentTarget.value)} />
          </label>
          <label className="monitor-field">Панель свёрнута
            <select value={value.hidden} onChange={event => setValue({ ...value, hidden: event.target.value as Monitoring['hidden'] })}>
              {hiddenPolicies.map(policy => <option value={policy} key={policy}>{hiddenLabels[policy]}</option>)}
            </select>
          </label>
          <label className="monitor-field">USB отключён
            <select value={value.disconnected ? 'always' : 'pause'} onChange={event => setValue({ ...value, disconnected: event.target.value === 'always' })}>
              <option value="pause">Приостановить всё</option>
              <option value="always">Только «Всегда»</option>
            </select>
          </label>
        </div>

        <section className="monitor-metrics" aria-labelledby="monitor-metrics-title">
          <div className="monitor-metrics-header">
            <div>
              <h3 id="monitor-metrics-title">Показатели</h3>
              <p>В режиме «На экране» сбор зависит от видимости карточки.</p>
            </div>
            <label className="catalog-search">
              <Icon name="search" size={17} />
              <input type="search" placeholder="Поиск" aria-label="Поиск показателей" value={query}
                onChange={event => setQuery(event.target.value)} />
            </label>
          </div>
          {Array.from(groups, ([group, options]) => <section className="monitor-group" key={group} aria-label={group}>
            <h4>{group}</h4>
            {options.map(metric => {
              const rule = monitoringRule(value, metric.id);
              const interval = monitoringInterval(value, metric);
              const editable = custom && !!metric.intervals?.[1];
              const text = Object.hasOwn(intervalTextById, metric.id) ? intervalTextById[metric.id]
                : rule.intervalMs === undefined ? '' : String(rule.intervalMs / 1000);
              const intervalValid = !text || isMonitoringInterval(metric.id, Number(text) * 1000);
              return <div className="monitor-metric" key={metric.id}>
                <span className="catalog-icon" style={{ '--swatch': metric.color } as CSSProperties}>
                  <Icon name={metricIcon(metric.id, metric.group)} size={17} />
                </span>
                <div className="monitor-metric-name"><span>{metric.label}</span><small>{intervalText(interval)}</small></div>
                <select className="monitor-mode" value={rule.mode} aria-label={`${metric.label} — режим сбора`}
                  onChange={event => updateRule(metric.id, { mode: event.target.value as MonitoringRule['mode'] })}>
                  {monitoringModes.map(mode => <option value={mode} key={mode}>{modes[mode]}</option>)}
                </select>
                {editable && <label className="monitor-interval">
                  <input type="number" min={minimumInterval(metric.id) / 1000} max={60} step={.5}
                    aria-label={`${metric.label} — интервал в секундах`} aria-invalid={!intervalValid}
                    title={`От ${formatMetricNumber(minimumInterval(metric.id) / 1000)} до 60 с с шагом 0,5 с`}
                    placeholder={formatMetricNumber(metric.intervals![1] / 1000)} value={text} onChange={event => {
                      const input = event.currentTarget.value;
                      const milliseconds = Number(input) * 1000;
                      setIntervalTextById(previous => ({ ...previous, [metric.id]: input }));
                      if (!input || isMonitoringInterval(metric.id, milliseconds)) {
                        updateRule(metric.id, { intervalMs: input ? milliseconds : undefined });
                      }
                    }} /><span>с</span>
                </label>}
              </div>;
            })}
          </section>)}
          {!groups.size && <p className="catalog-empty" role="status">Показатели не найдены.</p>}
          {custom && <p className="field-hint monitor-interval-hint">Очистите поле, чтобы вернуть стандартный интервал.</p>}
        </section>
      </div>
      <footer className="monitor-footer">
        <button type="button" className="button monitor-reset" onClick={() => {
          setValue(defaultMonitoring);
          setMinutes(String(defaultMonitoring.minutes));
          setIntervalTextById({});
        }}>Сбросить</button>
        <p role="status">{!validMinutes ? 'Укажите от 1 до 60 минут.' : invalidIntervals
          ? 'Проверьте интервалы обновления.' : 'Изменения вступят в силу после публикации.'}</p>
        <button type="submit" className="button primary-button" disabled={!validMinutes || invalidIntervals}>В черновик</button>
      </footer>
    </form>
  </dialog>;
}
