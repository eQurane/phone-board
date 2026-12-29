import type { Card, MetricDescriptor } from './model';
import { isTextSource, kinds, parameterKey, parameters, resolveLayer, type Layer, type Overrides, type Parameter } from './widgets';

export const names = { text: 'Заголовок', color: 'Цвет', source: 'Источник', precision: 'Точность', unit: 'Единицы' };

function Field({ layer, field, catalog, onChange }: {
  layer: Layer; field: Parameter; catalog: MetricDescriptor[]; onChange: (value: string | number) => void;
}) {
  const name = names[field];
  if (field === 'source') {
    const [id, argument, part] = (layer.source ?? '').split(':');
    const date = argument === 'date' || argument === 'dm';
    const selected = id === 'pc.clock' ? (date ? 'pc.clock:date' : 'pc.clock:time') : id;
    const ranked = id === 'processes.cpu' || id === 'processes.ram';
    function selectSource(next: string) {
      if (next === 'process.watch') return onChange('process.watch:phoneboard.exe');
      if (next === 'processes.cpu' || next === 'processes.ram') {
        return onChange(next + (ranked && argument ? ':' + argument + ':' + part : ':1:value'));
      }
      onChange(next);
    }
    return <>
      <label>{name}<select value={selected} onChange={event => selectSource(event.target.value)}>
        {layer.kind === 'value' && <optgroup label="Часы компьютера">
          <option value="pc.clock:date">Дата ПК</option><option value="pc.clock:time">Время ПК</option>
        </optgroup>}
        {catalog.filter(d => d.intervals && (layer.kind !== 'chart' || d.chartable))
          .map(d => <option key={d.id} value={d.id}>{d.label}</option>)}
      </select></label>
      {id === 'pc.clock' && <label>Формат<select value={layer.source} onChange={event => onChange(event.target.value)}>
        {date ? <>
          <option value="pc.clock:date">ДД.ММ.ГГГГ</option><option value="pc.clock:dm">ДД.ММ</option>
        </> : <>
          <option value="pc.clock:time">ЧЧ:ММ:СС</option><option value="pc.clock:hm">ЧЧ:ММ</option>
        </>}
      </select></label>}
      {id === 'process.watch' && <>
        <label>Имя процесса<input value={argument ?? ''} maxLength={80} placeholder="Пример.exe"
          onChange={event => onChange(id + ':' + event.target.value.replace(/:/g, '') + (part ? ':ram' : ''))} /></label>
        <label>Показатель<select value={part ?? 'cpu'} onChange={event =>
          onChange(id + ':' + argument + (event.target.value === 'ram' ? ':ram' : ''))}>
          <option value="cpu">CPU · %</option><option value="ram">RAM · МиБ</option>
        </select></label>
      </>}
      {ranked && <>
        <label>Позиция<select value={argument ?? '1'} onChange={event =>
          onChange(id + ':' + event.target.value + ':' + (part ?? 'value'))}>
          {[1,2,3,4,5].map(n => <option key={n}>{n}</option>)}
        </select></label>
        {layer.kind === 'value' && <label>Показывать<select value={part ?? 'value'} onChange={event =>
          onChange(id + ':' + (argument ?? '1') + ':' + event.target.value)}>
          <option value="name">Процесс и PID</option><option value="value">Значение</option>
        </select></label>}
      </>}
    </>;
  }
  if (field === 'precision') return <label>{name}<select value={layer.precision ?? 1}
    onChange={event => onChange(Number(event.target.value))}>
    {[0,1,2,3,4,5,6].map(n => <option key={n}>{n}</option>)}
  </select></label>;
  return <label>{name}<input type={field === 'color' ? 'color' : 'text'} value={layer[field] ?? ''}
    placeholder={field === 'unit' ? 'Из показателя' : undefined} onChange={event => onChange(event.target.value)} /></label>;
}

export function CardParameters({ card, catalog, onChange }: {
  card: Card; catalog: MetricDescriptor[]; onChange: (overrides?: Overrides) => void;
}) {
  const overrides = card.overrides ?? {};
  return <div className="widget-fields">
    <strong>{card.widget!.name}</strong>
    {!card.widget!.layers.some(layer => layer.open.length) && <small>Автор не открыл параметры для настройки.</small>}
    {card.widget!.layers.map((layer, i) => !!layer.open.length && <fieldset key={layer.id}>
      <legend>{i + 1} · {kinds[layer.kind]}</legend>
      {layer.open.map(field => {
        const key = parameterKey(layer, field);
        return <div className="widget-row" key={key}>
          <div><Field layer={resolveLayer(layer, overrides)} field={field} catalog={catalog}
            onChange={value => onChange({ ...overrides, [key]: value })} /></div>
          <button className="icon-button" disabled={!Object.hasOwn(overrides, key)} title={'Сбросить · ' + names[field]}
            onClick={() => {
              const next = { ...overrides };
              delete next[key];
              onChange(Object.keys(next).length ? next : undefined);
            }}>↺</button>
        </div>;
      })}
    </fieldset>)}
  </div>;
}

export function Dimension({ name, value, min = 1, onChange }: {
  name: string; value: number; min?: number; onChange: (n: number) => void;
}) {
  return <label>{name}<input type="number" min={min} max={8192} value={value}
    onChange={event => onChange(Math.max(min, Math.min(8192, Math.round(Number(event.target.value)))))} /></label>;
}

export function LayerProperties({ layer, catalog, update }: {
  layer: Layer; catalog: MetricDescriptor[]; update: (change: Partial<Layer>) => void;
}) {
  const thresholds = layer.thresholds ?? [];
  const numeric = !isTextSource(layer.source);
  return <>
    <div className="widget-geometry">{(['x','y','w','h'] as const).map(key =>
      <Dimension key={key} name={{ x:'X', y:'Y', w:'Ширина', h:'Высота' }[key]} value={layer[key]}
        min={key === 'x' || key === 'y' ? -8192 : 1} onChange={n => update({ [key]: n })} />)}
    </div>
    {parameters(layer.kind).filter(field => numeric || !['precision','unit'].includes(field) || layer.open.includes(field))
      .map(field => <div className="widget-row" key={field}>
      <div><Field layer={layer} field={field} catalog={catalog} onChange={value => update({ [field]: value })} /></div>
      <input type="checkbox" title={'Настраивать в карточке · ' + names[field]} checked={layer.open.includes(field)}
        onChange={e => update({ open: e.target.checked ? [...layer.open, field] : layer.open.filter(k => k !== field) })} />
    </div>)}
    <small>Отметьте параметры, доступные в карточке.</small>
    {['text','value'].includes(layer.kind) && <Dimension name="Размер шрифта" value={layer.font ?? 24} onChange={font => update({ font })} />}
    {layer.kind === 'value' && <label>Префикс<input value={layer.prefix ?? ''} onChange={e => update({ prefix: e.target.value })} /></label>}
    {layer.source !== undefined && <>
      <label>Нет данных<input value={layer.fallback ?? '—'} onChange={e => update({ fallback: e.target.value })} /></label>
    </>}
    {layer.source !== undefined && numeric && <>
      {!['value','chart'].includes(layer.kind) && <label>Максимум<input type="number" min="0" step="any" placeholder="Авто"
        value={layer.max ?? ''} onChange={e => update({ max: Number(e.target.value) > 0 ? Number(e.target.value) : undefined })} /></label>}
      {thresholds.map((rule, i) => <div key={i} className="widget-row">
        <label>От<input type="number" step="any" value={rule.at} onChange={e => update({
          thresholds: thresholds.map((r, j) => j === i ? { ...r, at: Number(e.target.value) } : r),
        })} /></label>
        <input type="color" aria-label="Цвет порога" value={rule.color} onChange={e => update({
          thresholds: thresholds.map((r, j) => j === i ? { ...r, color: e.target.value } : r),
        })} />
        <button className="icon-button" title="Убрать порог" onClick={() => update({ thresholds: thresholds.filter(r => r !== rule) })}>×</button>
      </div>)}
      <button className="button" onClick={() => update({ thresholds: [...thresholds, { at: 60 + thresholds.length * 20,
        color: thresholds.length ? '#ff6161' : '#ffa544' }] })}>+ Порог</button>
    </>}
  </>;
}
