import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { BuilderPreview } from './live-preview';
import type { DraftControls, WidgetDraft } from './editor-draft';
import type { MetricDescriptor, Metrics, Monitoring } from './model';
import { isContainer, kinds, parameters, validWidget, type Kind, type Layer, type Widget } from './widgets';
import { WidgetCanvas } from './widget-canvas';
import { WidgetPreview } from './widget-preview';
import { LayerActions, WidgetTree } from './widget-tree';
import { copyLayers, editable, layerName, nudge, runAction, type LayerAction } from './widget-operations';
import { editWidget, startSession, travelWidget } from './widget-session';
import { Dimension, LayerProperties } from './widget-fields';
import { ResourceField, type Upload } from './resource-library';
import type { Resource } from './widgets';

function makeLayer(widget: Widget, kind: Kind): Layer {
  if (isContainer(kind)) return {
    id: crypto.randomUUID(), kind, open: [], color: '#87e9c7', x:0, y:0, w:widget.width, h:widget.height,
    widthMode:'fill', heightMode:'fill', gap:8,
  };
  const background = kind === 'background';
  const square = ['ring', 'circle', 'arc', 'icon','cover'].includes(kind);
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
    ...(kind === 'button' && {action:'next', radius:10, font:16, background:'#263342'}),
    ...(parameters(kind).includes('source') && { source: 'cpu' }),
  };
}

export function WidgetBuilder({ draft, setDraft, autosave, catalog, metrics, monitoring, folders, count, busy, onSave, onBack, resources, upload, pages }: {
  pages: {id:string;name:string}[];
  resources: Resource[]; upload: Upload;
  draft: WidgetDraft; setDraft: (draft: WidgetDraft) => void; autosave: DraftControls;
  catalog: MetricDescriptor[]; metrics: Metrics | null; monitoring?: Monitoring;
  folders: string[]; count: number; busy: boolean; onSave: (widget: Widget) => void; onBack: () => void;
}) {
  const previewControls = useContext(BuilderPreview);
  const [session, setSession] = useState(() => startSession(draft.current));
  const { widget, ids, past, future } = session;
  const [left, toggleLeft] = useState(true);
  const [right, toggleRight] = useState(true);
  const [preview, showPreview] = useState(false);
  const exit = useRef<HTMLDialogElement>(null);
  const [clipboard, setClipboard] = useState<Layer[]>([]);
  const group = useRef(0);
  const layer = ids.length === 1 ? widget.layers.find(item => item.id === ids[0]) : undefined;
  const normalized = { ...widget, name: widget.name.trim(), folder: widget.folder?.trim() || undefined };
  const valid = validWidget(normalized);
  const dirty = JSON.stringify(draft.initial) !== JSON.stringify(widget);
  useLayoutEffect(() => {
    if (draft.current !== widget) setDraft({ ...draft, current: widget });
  }, [draft, widget, setDraft]);

  function back() {
    if (dirty) exit.current?.showModal();
    else onBack();
  }
  function save() {
    if (!busy && valid) {
      exit.current?.close();
      onSave(normalized);
    }
  }
  function select(selection: string[]) {
    setSession(current => ({ ...current, ids:selection, group:undefined }));
  }
  function commit(next: Widget, selection = ids) {
    setSession(current => editWidget(current, next, selection));
  }
  function change(patch: Partial<Widget>) {
    const field = document.activeElement;
    const batch = field instanceof HTMLInputElement && field.type !== 'checkbox' ? group.current : undefined;
    setSession(current => editWidget(current, { ...current.widget, ...patch }, current.ids, batch));
  }
  function update(patch: Partial<Layer>) {
    if (!layer || !editable(widget.layers, layer.id)) return;
    change({ layers: widget.layers.map(item => item === layer ? { ...item, ...patch } : item) });
  }
  function travel(direction: 'undo' | 'redo') {
    setSession(current => travelWidget(current, direction));
  }
  function command(action: LayerAction, selection = ids) {
    if (action === 'copy') {
      if (selection.length) setClipboard(copyLayers(widget, selection));
      return;
    }
    if (action === 'rename') {
      const item = widget.layers.find(item => item.id === selection[0]);
      if (!item || selection.length !== 1 || !editable(widget.layers,item.id)) return;
      const name = prompt('Название слоя', layerName(item))?.trim();
      if (name) commit({ ...widget, layers: widget.layers.map(l => l === item
        ? { ...item, name:[...name].slice(0,32).join('') } : l) }, selection);
      return;
    }
    const result = runAction(widget,selection,action,clipboard,{metrics,monitoring});
    commit(result.widget,result.ids);
  }

  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (busy || e.defaultPrevented || preview || exit.current?.open) return;
      const ctrl = e.ctrlKey || e.metaKey;
      const code = e.code;
      if (code === 'Escape') { e.preventDefault(); back(); return; }
      if (ctrl && code === 'KeyS') { e.preventDefault(); save(); return; }
      const field = e.target instanceof HTMLElement ? e.target : null;
      if (field?.matches('input:not([type=checkbox],[type=color]),textarea') || field?.isContentEditable) return;
      const actions: Record<string,LayerAction> = ctrl
        ? { KeyD:'duplicate', KeyG:e.shiftKey ? 'ungroup' : 'group', KeyC:'copy', KeyV:'paste' }
        : { Delete:'delete', F2:'rename' };
      if (ctrl && (code === 'KeyZ' || code === 'KeyY')) travel(code === 'KeyY' || e.shiftKey ? 'redo' : 'undo');
      else if (field?.matches('input,select') && !ctrl) return;
      else if (actions[code]) command(actions[code]);
      else if (!ctrl && code.startsWith('Arrow')) {
        const step = e.shiftKey ? 10 : 1;
        commit(nudge(widget, ids, code === 'ArrowRight' ? step : code === 'ArrowLeft' ? -step : 0,
          code === 'ArrowDown' ? step : code === 'ArrowUp' ? -step : 0));
      } else return;
      e.preventDefault();
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });

  return <div className="widget-builder" inert={busy} onFocusCapture={() => group.current++}>
    <header className="widget-toolbar">
      <button className="button" onClick={back}>← Назад</button>
      <input aria-label="Название виджета" maxLength={32} value={widget.name} onChange={e => change({ name: e.target.value })} />
      <button className="icon-button" title="Отменить (Ctrl+Z)" disabled={!past.length} onClick={() => travel('undo')}>↶</button>
      <button className="icon-button" title="Повторить (Ctrl+Y)" disabled={!future.length} onClick={() => travel('redo')}>↷</button>
      <span className="widget-spacer" />
      {previewControls}
      <span>{autosave.status}</span>
      {autosave.error && <span role="alert">{autosave.error}</span>}
      <span>{valid ? 'Затронуто карточек · ' + count : 'Проверьте название, размеры, источники и файлы'}</span>
      <button className="button" onClick={() => showPreview(true)}>Предпросмотр</button>
      <button className="button primary-button" disabled={!valid} onClick={save}>Сохранить</button>
    </header>
    <div className="widget-studio">
      {left && <aside>
        <h3>Палитра</h3>
        <div className="widget-palette">{(Object.keys(kinds) as Kind[]).map(kind =>
          <button className="button" key={kind} onClick={() => {
            const item = makeLayer(widget,kind);
            commit({ ...widget, layers: kind === 'background' ? [item, ...widget.layers] : [...widget.layers,item] }, [item.id]);
          }}>{kinds[kind]}</button>)}</div>
        <WidgetTree {...{widget,ids,select,commit,command,metrics,monitoring}} canPaste={!!clipboard.length} />
      </aside>}
      <main>
        <div className="widget-toolbar">
          <button className="icon-button" aria-label="Палитра и слои" aria-expanded={left} onClick={() => toggleLeft(!left)}>{left ? '‹' : '›'}</button>
          <span>{widget.width} × {widget.height} px</span>
          <select aria-label="Масштабирование виджета" value={widget.mode ?? 'fit'}
            onChange={e => change({mode:e.target.value as Widget['mode']})}>
            <option value="fit">Fit</option><option value="stretch">Stretch</option><option value="responsive">Responsive</option>
          </select>
          <button className="icon-button" aria-label="Свойства" aria-expanded={right} onClick={() => toggleRight(!right)}>{right ? '›' : '‹'}</button>
        </div>
        <WidgetCanvas {...{widget,ids,select,metrics,monitoring}} commit={(next, selection) => {
          commit(next, selection);
          autosave.afterDrag();
        }} />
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
        {!!ids.length && <LayerActions {...{widget,ids,command}} />}
        {layer && <>
          <h3>{layerName(layer)}</h3>
          {editable(widget.layers,layer.id) ? <>
            <div className="widget-row">
              <button className="icon-button" title="Выше" onClick={() => command('up')}>↑</button>
              <button className="icon-button" title="Ниже" onClick={() => command('down')}>↓</button>
              <button className="button" onClick={() => command('delete')}>Удалить слой</button>
            </div>
            <ResourceField {...{layer,resources,upload,update}} />
            <LayerProperties layer={layer} catalog={catalog} update={update} pages={pages}
              inFlow={widget.layers.some(p => p.id === layer.parent && p.kind !== 'group')} />
          </> : <small>Редактирование недоступно. Проверьте блокировки в дереве слоёв.</small>}
        </>}
      </aside>}
    </div>
    {preview && <WidgetPreview {...{widget,metrics,catalog,monitoring}} close={() => showPreview(false)} />}
    <dialog ref={exit} className="widget-dialog publications" aria-label="Выход из конструктора">
      <h2>Сохранить изменения виджета?</h2>
      <p>Затронуто карточек в черновике · {count}</p>
      <footer className="widget-toolbar">
        <button className="button" onClick={() => exit.current?.close()}>Продолжить работу</button>
        <button className="button" onClick={onBack}>Отбросить</button>
        <button className="button primary-button" disabled={!valid} onClick={save}>Сохранить</button>
      </footer>
    </dialog>
  </div>;
}
