import { useRef, useState, type PointerEvent } from 'react';
import type { MetricDescriptor, Metrics, Monitoring } from './model';
import { kinds, parameters, validWidget, type Kind, type Layer, type Widget } from './widgets';
import { WidgetView } from './widget-view';
import { Dimension, LayerProperties } from './widget-fields';

function makeLayer(widget: Widget, kind: Kind): Layer {
  const background = kind === 'background';
  const square = ['ring', 'circle', 'arc'].includes(kind);
  const width = Math.max(1, Math.round(widget.width * .56));
  const height = Math.max(1, Math.round(widget.height * .2));
  const side = Math.min(width, height * 2);
  return {
    id: crypto.randomUUID(), kind, open: [], color: background ? '#1b1f24' : '#87e9c7',
    x: background ? 0 : Math.round(widget.width * .06),
    y: background ? 0 : Math.round(widget.height * (.07 + widget.layers.length % 4 * .21)),
    w: background ? widget.width : square ? side : kind === 'vertical' ? 16 : width,
    h: background ? widget.height : square || kind === 'vertical' || kind === 'chart' ? side : kind === 'line' ? 1 : height,
    ...(kind === 'text' && { text: 'Текст', font: 22 }),
    ...(parameters(kind).includes('source') && { source: 'cpu' }),
  };
}

export function WidgetBuilder({ initial, catalog, metrics, monitoring, folders, count, busy, onSave, onBack }: {
  initial: Widget; catalog: MetricDescriptor[]; metrics: Metrics | null; monitoring?: Monitoring;
  folders: string[]; count: number; busy: boolean; onSave: (widget: Widget) => void; onBack: () => void;
}) {
  const [widget, setWidget] = useState(initial);
  const [selection, select] = useState(initial.layers[0]?.id);
  const [left, toggleLeft] = useState(true);
  const [right, toggleRight] = useState(true);
  const [past, setPast] = useState<Widget[]>([]);
  const [future, setFuture] = useState<Widget[]>([]);
  const layer = widget.layers.find(item => item.id === selection);
  const drag = useRef<{ initial: Widget; layer: Layer; x: number; y: number; scale: number } | null>(null);
  const normalized = { ...widget, name: widget.name.trim(), folder: widget.folder?.trim() || undefined };
  const valid = validWidget(normalized);
  const save = () => onSave(normalized);
  function change(patch: Partial<Widget>) {
    setPast([...past.slice(-99), widget]);
    setFuture([]);
    setWidget({ ...widget, ...patch });
  }
  function update(patch: Partial<Layer>) {
    change({ layers: widget.layers.map(item => item === layer ? { ...item, ...patch } : item) });
  }
  function reorder(offset: number) {
    if (!layer) return;
    const layers = [...widget.layers];
    const i = layers.indexOf(layer);
    layers.splice(i, 1);
    layers.splice(i + offset, 0, layer);
    change({ layers });
  }
  function start(e: PointerEvent<SVGGElement>, item: Layer) {
    if (e.button !== 0) return;
    const scale = e.currentTarget.getScreenCTM()?.a;
    if (!scale) return;
    select(item.id);
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { initial: widget, layer: item, x: e.clientX, y: e.clientY, scale };
  }
  function move(e: PointerEvent) {
    if (!drag.current) return;
    const { initial, layer, x, y, scale } = drag.current;
    setWidget({ ...initial, layers: initial.layers.map(item => item !== layer ? item : {
      ...item, x: item.x + Math.round((e.clientX - x) / scale), y: item.y + Math.round((e.clientY - y) / scale),
    }) });
  }
  function end() {
    if (drag.current && widget !== drag.current.initial) {
      setPast([...past.slice(-99), drag.current.initial]);
      setFuture([]);
    }
    drag.current = null;
  }
  return <div className="widget-builder" inert={busy} onKeyDown={e => {
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyS') { e.preventDefault(); if (valid) save(); }
  }}>
    <header className="widget-toolbar">
      <button className="button" onClick={() => {
        if (initial === widget || confirm('Вернуться в библиотеку и отбросить правки виджета?')) onBack();
      }}>← Назад</button>
      <input aria-label="Название виджета" maxLength={32} value={widget.name} onChange={e => change({ name: e.target.value })} />
      <button className="icon-button" title="Отменить" disabled={!past.length} onClick={() => {
        setWidget(past.at(-1)!); setPast(past.slice(0,-1)); setFuture([...future, widget]);
      }}>↶</button>
      <button className="icon-button" title="Повторить" disabled={!future.length} onClick={() => {
        setWidget(future.at(-1)!); setFuture(future.slice(0,-1)); setPast([...past, widget]);
      }}>↷</button>
      <span className="widget-spacer" />
      <span>{valid ? 'Затронуто карточек · ' + count : 'Проверьте название и источники'}</span>
      <button className="button primary-button" disabled={!valid} onClick={save}>Сохранить</button>
    </header>
    <div className="widget-studio">
      {left && <aside>
        <h3>Палитра</h3>
        <div className="widget-palette">{(Object.keys(kinds) as Kind[]).map(kind =>
          <button className="button" key={kind} onClick={() => {
            const item = makeLayer(widget, kind);
            change({ layers: kind === 'background' ? [item, ...widget.layers] : [...widget.layers, item] });
            select(item.id);
          }}>{kinds[kind]}</button>)}</div>
        <h3>Слои · {widget.layers.length}</h3>
        <div role="tree" aria-label="Слои">{[...widget.layers].reverse().map((item,i) =>
          <button role="treeitem" aria-selected={item === layer} className="widget-layer" key={item.id}
            onClick={() => select(item.id)}>
            <span>{widget.layers.length - i}</span>{item.text || kinds[item.kind]} {item.source && ' · ' + item.source}
          </button>)}</div>
      </aside>}
      <main>
        <div className="widget-toolbar">
          <button className="icon-button" aria-label="Палитра и слои" aria-expanded={left} onClick={() => toggleLeft(!left)}>{left ? '‹' : '›'}</button>
          <span>{widget.width} × {widget.height} px</span>
          <button className="icon-button" aria-label="Свойства" aria-expanded={right} onClick={() => toggleRight(!right)}>{right ? '›' : '‹'}</button>
        </div>
        <div className="widget-stage">
          <div className="widget-sheet" style={{ aspectRatio: widget.width / widget.height,
            width: `min(92cqw, ${88 * widget.width / widget.height}cqh)` }}
            onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}>
            <WidgetView widget={widget} metrics={metrics} monitoring={monitoring} selected={selection} onDrag={start} />
          </div>
        </div>
      </main>
      {right && <aside className="widget-fields">
        <h3>Холст виджета</h3>
        <select aria-label="Размер холста" value={widget.width + '×' + widget.height} onChange={e => {
          const [width, height] = e.target.value.split('×').map(Number); change({ width, height });
        }}>
          <option disabled value="">Свой размер</option>
          {['360×200','240×240','480×160','320×480','640×360'].map(size => <option key={size}>{size}</option>)}
        </select>
        <div className="widget-geometry">
          <Dimension name="Ширина, px" value={widget.width} onChange={width => change({ width })} />
          <Dimension name="Высота, px" value={widget.height} onChange={height => change({ height })} />
        </div>
        <label>Папка<input list="widget-folders" maxLength={32} placeholder="Без папки" value={widget.folder ?? ''}
          onChange={e => change({ folder: e.target.value })} /></label>
        <datalist id="widget-folders">{folders.map(name => <option value={name} key={name} />)}</datalist>
        {layer && <>
          <h3>{kinds[layer.kind]}</h3>
          <div className="widget-row">
            <button className="icon-button" title="Выше" disabled={layer === widget.layers.at(-1)} onClick={() => reorder(1)}>↑</button>
            <button className="icon-button" title="Ниже" disabled={layer === widget.layers[0]} onClick={() => reorder(-1)}>↓</button>
            <button className="button" onClick={() => change({ layers: widget.layers.filter(item => item !== layer) })}>Удалить слой</button>
          </div>
          <LayerProperties layer={layer} catalog={catalog} update={update} />
        </>}
      </aside>}
    </div>
  </div>;
}
