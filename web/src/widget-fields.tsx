import type { Card, MetricDescriptor } from './model';
import { useContext } from 'react';
import { WidgetContext } from './widget-controls';
import { actions, audioApp, audioLayer, isContainer, isRanking, kinds, parameterKey, parameters, rankSource, resolveLayer, sourceParts, watchSource,
  type Layer, type Overrides, type Parameter } from './widgets';

export const names = { text: 'Заголовок', color: 'Цвет', source: 'Источник', precision: 'Точность', unit: 'Единицы' };

function Field({ layer, field, catalog, onChange }: {
  layer: Layer; field: Parameter; catalog: MetricDescriptor[]; onChange: (value: string | number) => void;
}) {
  const name = names[field];
  if (field === 'source') {
    const { id, argument, part, ranked } = sourceParts(layer.source);
    const date = argument === 'date' || argument === 'dm';
    const selected = id === 'pc.clock' ? (date ? 'pc.clock:date' : 'pc.clock:time') : id;
    function selectSource(next: string) {
      if (next === 'process.watch') return onChange(watchSource());
      if (isRanking(next)) return onChange(ranked ? rankSource(next, argument, part) : rankSource(next));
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
          onChange={event => onChange(watchSource(event.target.value.replace(/:/g, ''), part))} /></label>
        <label>Показатель<select value={part ?? 'cpu'} onChange={event =>
          onChange(watchSource(argument, event.target.value))}>
          <option value="cpu">CPU · %</option><option value="ram">RAM · МиБ</option>
        </select></label>
      </>}
      {ranked && <>
        <label>Позиция<select value={argument ?? '1'} onChange={event =>
          onChange(rankSource(id, event.target.value, part))}>
          {[1,2,3,4,5].map(n => <option key={n}>{n}</option>)}
        </select></label>
        {layer.kind === 'value' && <label>Показывать<select value={part ?? 'value'} onChange={event =>
          onChange(rankSource(id, argument, event.target.value))}>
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

export function LayerProperties({ layer, catalog, update, inFlow, pages }: {
  pages: {id:string;name:string}[];
  layer: Layer; catalog: MetricDescriptor[]; update: (change: Partial<Layer>) => void; inFlow: boolean;
}) {
  const thresholds = layer.thresholds ?? [];
  const {media} = useContext(WidgetContext);
  const apps = [...new Set(media?.mixer?.apps.map(app => app.label).filter(audioApp))];
  const {action} = layer;
  const numeric = !sourceParts(layer.source).text;
  const container = isContainer(layer.kind);
  const flow = layer.kind === 'row' || layer.kind === 'column';
  return <>
    {layer.kind === 'button' && <>
      <label>Действие<select value={action} onChange={e => {
        const next = e.target.value as Layer['action'];
        const audio = audioLayer({...layer,action:next});
        update({action:next, targetPageId:next === 'page' ? pages[0]?.id : undefined,
          app:audio ? layer.app : undefined, step:next === 'volumeUp' || next === 'volumeDown' ? layer.step : undefined});
      }}>
        {Object.entries(actions).map(([key,name]) => <option key={key} value={key}>{name}</option>)}
      </select></label>
      {action === 'page' && <>
        <label>Страница<select value={layer.targetPageId} onChange={e=>update({targetPageId:e.target.value})}>
          {!pages.some(p=>p.id === layer.targetPageId) && <option value={layer.targetPageId}>Страница удалена</option>}
          {pages.map(page=><option key={page.id} value={page.id}>{page.name}</option>)}
        </select></label>
        <small>В другой ориентации кнопка откроет следующую страницу.</small>
      </>}
      <label>Текст кнопки<input value={layer.text ?? ''} placeholder={actions[action!]}
        onChange={e=>update({text:e.target.value || undefined})} /></label>
    </>}
    {audioLayer(layer) && <>
      <label>Выход звука<select value={layer.app === undefined ? 'master' : 'app'}
        onChange={e => update({app:e.target.value === 'app' ? apps[0] ?? '' : undefined})}>
        <option value="master">Общий выход</option><option value="app">Приложение</option>
      </select></label>
      {layer.app !== undefined && <>
        <label>Имя EXE<input list="mixer-apps" value={layer.app} maxLength={80} placeholder="Player.exe"
          onChange={e => update({app:e.target.value})} /></label>
        <datalist id="mixer-apps">{apps.map(name => <option key={name} value={name} />)}</datalist>
        {!audioApp(layer.app) && <small>Введите имя файла с расширением .exe</small>}
        <small>Для управления нужен один сеанс приложения на текущем выходе.</small>
      </>}
      {(action === 'volumeUp' || action === 'volumeDown') &&
        <label>Шаг, %<input type="number" min={1} max={100} value={layer.step ?? 5}
          onChange={e=>update({step:Math.min(100,Math.max(1,Math.round(Number(e.target.value))))})} /></label>}
    </>}
    {inFlow && <small>Положение задаёт родительский контейнер.</small>}
    <div className="widget-geometry">{(['x','y','w','h'] as const).map(key =>
      (!inFlow || key === 'w' || key === 'h') &&
      <Dimension key={key} name={{ x:'X', y:'Y', w:'Ширина', h:'Высота' }[key]} value={layer[key]}
        min={key === 'x' || key === 'y' ? -8192 : 1} onChange={n => update({ [key]: n })} />)}
      <label>Поворот, °<input type="number" step="any" value={layer.rotation ?? 0}
        onChange={e => update({rotation:Number(e.target.value)})} /></label>
      <label>Непрозрачность, %<input type="number" min={0} max={100} value={Math.round((layer.opacity ?? 1)*100)}
        onChange={e => update({opacity:Math.max(0, Math.min(100,Number(e.target.value))) / 100})} /></label>
    </div>
    <div className="widget-geometry">
      {(['widthMode','heightMode'] as const).map(key =>
        <label key={key}>{key === 'widthMode' ? 'По ширине' : 'По высоте'}
          <select value={layer[key] ?? 'fixed'} onChange={e => update({[key]:e.target.value})}>
            <option value="fixed">Фикс.</option><option value="hug">По содержимому</option><option value="fill">Заполнить</option>
          </select>
        </label>)}
    </div>
    <details className="widget-limits">
      <summary>Ограничения размера</summary>
      <div className="widget-geometry">{(['minW','maxW','minH','maxH'] as const).map(key =>
        <label key={key}>{{minW:'Мин. ширина',maxW:'Макс. ширина',minH:'Мин. высота',maxH:'Макс. высота'}[key]}
          <input type="number" min={1} max={8192} placeholder={key.startsWith('min') ? '1' : '8192'}
            value={layer[key] ?? ''} onChange={e => update({[key]:e.target.value
              ? Math.max(1,Math.min(8192,Math.round(Number(e.target.value)))) : undefined})} />
        </label>)}</div>
    </details>
    {container && <>
      <label>Размещение<select value={layer.kind} onChange={e => update({kind:e.target.value as Layer['kind']})}>
        <option value="group">Свободное</option><option value="row">По горизонтали</option><option value="column">По вертикали</option>
      </select></label>
      {flow && <>
        <div className="widget-geometry">{(['alignX','alignY'] as const).map(key =>
          <label key={key}>{key === 'alignX' ? 'По горизонтали' : 'По вертикали'}
            <select value={layer[key] ?? 'start'} onChange={e => update({[key]:e.target.value})}>
              <option value="start">Начало</option><option value="center">Центр</option>
              <option value="end">Конец</option><option value="between">Равномерно</option>
            </select>
          </label>)}</div>
        <div className="widget-geometry">
          <Dimension name="Интервал, px" value={layer.gap ?? 0} min={0} onChange={gap => update({gap})} />
          <label>Перенос<input type="checkbox" checked={!!layer.wrap} onChange={e => update({wrap:e.target.checked})} /></label>
        </div>
      </>}
      <div className="widget-geometry">
        {(['paddingTop','paddingRight','paddingBottom','paddingLeft'] as const).map(key =>
          <Dimension key={key} min={0} name={{paddingTop:'Отступ сверху',paddingRight:'Справа',paddingBottom:'Снизу',paddingLeft:'Слева'}[key]}
            value={layer[key] ?? 0} onChange={n => update({[key]:n})} />)}
      </div>
    </>}
    <div className="widget-geometry">
      <Dimension min={0} name="Скругление" value={layer.radius ?? 0} onChange={radius => update({radius})} />
      <label>Обрезать<input type="checkbox" checked={layer.clip ?? !container} onChange={e => update({clip:e.target.checked})} /></label>
      <label>Фон слоя<input type="checkbox" checked={!!layer.background}
        onChange={e => update({background:e.target.checked ? '#252c34' : undefined})} /></label>
      {layer.background && <label>Цвет фона<input type="color" value={layer.background}
        onChange={e => update({background:e.target.value})} /></label>}
    </div>
    {parameters(layer.kind).filter(field => numeric || !['precision','unit'].includes(field) || layer.open.includes(field))
      .map(field => <div className="widget-row" key={field}>
      <div><Field layer={layer} field={field} catalog={catalog} onChange={value => update({ [field]: value })} /></div>
      <input type="checkbox" title={'Настраивать в карточке · ' + names[field]} checked={layer.open.includes(field)}
        onChange={e => update({ open: e.target.checked ? [...layer.open, field] : layer.open.filter(k => k !== field) })} />
    </div>)}
    {!!parameters(layer.kind).length && <small>Отметьте параметры, доступные в карточке.</small>}
    {['text','value','button','track','artist','playback','volume','sound'].includes(layer.kind) &&
      <Dimension name="Размер шрифта" value={layer.font ?? 24} onChange={font => update({ font })} />}
    {layer.kind === 'value' && <label>Префикс<input value={layer.prefix ?? ''} onChange={e => update({ prefix: e.target.value })} /></label>}
    {(layer.source !== undefined || ['track','artist','playback','volume','sound'].includes(layer.kind)) && <>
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
