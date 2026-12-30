import { useEffect, useId, useMemo, useRef, useState, type PointerEvent } from 'react';
import type { Metrics, Monitoring, Rect } from './model';
import {
  alignDrag, alignResize, canvasPoint, center, difference, handleAxes, layerBounds, marqueeIds,
  measureGap, rectBetween, rotate, selectionFrame, transformLayers, turn, zoomAt,
  type CanvasView, type Frame, type Handle, type Point, type Segment,
} from './widget-gestures';
import { layoutWidget, worldLayers } from './widget-layout';
import { duplicateLayers, moveLayers, roots } from './widget-operations';
import { WidgetView } from './widget-view';
import { layerIndex, type Layer, type Widget } from './widgets';
import './widget-canvas.css';

type Props = {
  widget: Widget;
  ids: string[];
  select: (ids: string[]) => void;
  commit: (widget: Widget, ids?: string[]) => void;
  metrics: Metrics | null;
  monitoring?: Monitoring;
};
type Backdrop = 'checker' | 'light' | 'dark';
type Size = { width: number; height: number };
type Preview = { widget: Widget; ids: string[]; peers?: Rect[] };
type Start = { pointer: number; view: CanvasView; origin: Point; initialIds: string[] };
type Edit = Start & {
  type: 'edit'; mode: 'move' | 'resize' | 'rotate'; handle?: Handle;
  frame: Frame; bounds: Rect; peers: Rect[]; layout: Layer[]; world: Layer[];
  widget: Widget; ids: string[]; selection: string[]; clicked?: string; toggle?: boolean;
  copy: boolean; clone?: ReturnType<typeof duplicateLayers>;
};
type Gesture = (Start & { type: 'pan' }) | (Start & { type: 'marquee'; extend: boolean }) | Edit;

const handles: Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const cursors = ['ew', 'nwse', 'ns', 'nesw'];
const minScale = .005;
const maxScale = 16;
const dragThreshold = 3;

function centered(available: Size, canvas: Size, scale: number): CanvasView {
  return { x: (available.width - canvas.width * scale) / 2, y: (available.height - canvas.height * scale) / 2, scale };
}

function fitted(available: Size, canvas: Size): CanvasView {
  if (!available.width || !available.height) return centered(available, canvas, 1);
  const scale = Math.min(maxScale, Math.max(minScale, Math.min(
    Math.max(1, available.width - 80) / canvas.width, Math.max(1, available.height - 80) / canvas.height)));
  return centered(available, canvas, scale);
}

function isTextControl(target: EventTarget | null) {
  return target instanceof Element && !!target.closest('input, textarea, select, [contenteditable=true]');
}

function hitLayer(target: EventTarget | null) {
  return target instanceof Element ? target.closest('[data-layer-id]')?.getAttribute('data-layer-id') ?? undefined : undefined;
}

function selectedAncestor(layers: Layer[], id: string | undefined, ids: string[]) {
  const byId = new Map(layers.map(layer => [layer.id, layer]));
  for (let candidate = id; candidate; candidate = byId.get(candidate)?.parent) {
    if (ids.includes(candidate)) return candidate;
  }
  return id;
}

function sameIds(a: string[], b: string[]) {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

function transformAttribute(frame: Rect & { rotation?: number }) {
  const pivot = center(frame);
  return `rotate(${frame.rotation ?? 0} ${pivot.x} ${pivot.y})`;
}

// Flow children are positioned by their sequence. Convert a drag into an insertion beside a sibling.
function moveWithFlow(widget: Widget, layout: Layer[], world: Layer[], ids: string[], delta: Point, dragged?: string) {
  const byId = new Map(layout.map(layer => [layer.id, layer]));
  const worldById = new Map(world.map(layer => [layer.id, layer]));
  const flows = new Map<string, Layer[]>();
  const free: string[] = [];
  for (const id of ids) {
    const item = byId.get(id);
    const parent = item?.parent && byId.get(item.parent);
    if (item && parent && (parent.kind === 'row' || parent.kind === 'column')) {
      flows.set(parent.id, [...flows.get(parent.id) ?? [], item]);
    } else free.push(id);
  }
  let next = transformLayers(widget, layout, world, free, { type: 'move', delta });
  for (const [parentId, items] of flows) {
    const parent = worldById.get(parentId)!;
    const localDelta = rotate(delta, -(parent.rotation ?? 0));
    const reference = items.find(item => item.id === dragged) ?? items[0];
    const anchor = center(reference);
    const main = parent.kind === 'row' ? 'x' : 'y';
    const cross = main === 'x' ? 'y' : 'x';
    const itemIds = new Set(items.map(item => item.id));
    const siblings = layout.filter(item => item.parent === parentId && !itemIds.has(item.id));
    if (!siblings.length) continue;
    const point = { x: anchor.x + localDelta.x, y: anchor.y + localDelta.y };
    const distance = (item: Layer) => {
      const pivot = center(item);
      const size = cross === 'x' ? item.w : item.h;
      const across = Math.max(0, Math.abs(point[cross] - pivot[cross]) - size / 2);
      return Math.hypot(point[main] - pivot[main], across * 3);
    };
    const neighbor = siblings.reduce((closest, item) => distance(item) < distance(closest) ? item : closest);
    const placement = point[main] < center(neighbor)[main] ? 'before' : 'after';
    const order = next.layers.filter(item => item.parent === parentId).map(item => item.id);
    const reordered = moveLayers(next, [...itemIds], neighbor.id, placement).widget;
    const newOrder = reordered.layers.filter(item => item.parent === parentId).map(item => item.id);
    if (!sameIds(order, newOrder)) next = reordered;
  }
  return next;
}

export function WidgetCanvas({ widget, ids, select, commit, metrics, monitoring }: Props) {
  const viewport = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const pointerInside = useRef(false);
  const spacePressed = useRef(false);
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  const [manualView, setView] = useState<CanvasView | null>(null);
  const [preview, setPreview] = useState<Preview>();
  const [marquee, setMarquee] = useState<{ rect: Rect; ids: string[] }>();
  const [space, setSpace] = useState(false);
  const [alt, setAlt] = useState(false);
  const [hover, setHover] = useState<string>();
  const [panning, setPanning] = useState(false);
  const [backdrop, setBackdrop] = useState<Backdrop>('checker');
  const [showGrid, setShowGrid] = useState(false);
  const [gridInput, setGridInput] = useState('8');
  const [snap, setSnap] = useState(false);
  const [keepRatio, setKeepRatio] = useState(false);
  const patternId = useId();
  const grid = Math.min(512, Math.max(1, Math.round(Number(gridInput) || 8)));
  const view = manualView ?? fitted(size, widget);
  const canvas = { x: 0, y: 0, w: widget.width, h: widget.height };
  const display = preview?.widget ?? widget;
  const displayIds = marquee?.ids ?? preview?.ids ?? ids;
  const layout = useMemo(() => layoutWidget(display, display.width, display.height, metrics, monitoring),
    [display, metrics, monitoring]);
  const world = useMemo(() => worldLayers(layout), [layout]);
  const { editable } = useMemo(() => layerIndex(display.layers), [display.layers]);
  const selected = roots(world, displayIds);
  const movable = selected.filter(layer => editable(layer.id));
  const frame = selectionFrame(movable);
  const selectedBounds = selectionFrame(selected.map(layer => ({ ...layer, ...layerBounds(layer), rotation: 0 })));
  const movableBounds = selectionFrame(movable.map(layer => ({ ...layer, ...layerBounds(layer), rotation: 0 })));
  const hovered = world.find(layer => layer.id === hover && !displayIds.includes(layer.id));
  const measures = alt && selectedBounds && !marquee && !gesture.current
    ? measureGap(selectedBounds, hovered ? layerBounds(hovered) : canvas, hovered ? undefined : true) : [];
  const guides: Segment[] = preview?.peers && movableBounds
    ? alignDrag(movableBounds, { x: 0, y: 0 }, preview.peers, 0, .5).guides : [];

  useEffect(() => {
    const element = viewport.current!;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setSize({ width, height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const element = viewport.current!;
    function wheel(event: WheelEvent) {
      event.preventDefault();
      if (gesture.current) return;
      const bounds = element.getBoundingClientRect();
      const point = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? bounds.height : 1);
      setView(current => {
        const previous = current ?? fitted({ width: bounds.width, height: bounds.height }, widget);
        const scale = Math.max(minScale, Math.min(maxScale, previous.scale * Math.exp(-delta * .002)));
        return zoomAt(previous, point, scale);
      });
    }
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [widget.width, widget.height]);

  useEffect(() => {
    function keyDown(event: KeyboardEvent) {
      const active = event.target instanceof Element ? event.target : document.activeElement;
      if (!active || active.closest('dialog') !== viewport.current?.closest('dialog') ||
        !active.closest('.widget-builder') || active.closest('[inert]')) return;
      if (event.code === 'Escape' && gesture.current) {
        event.preventDefault();
        event.stopImmediatePropagation();
        clearGesture(true);
      }
      if (event.code === 'Space' && !isTextControl(event.target) &&
          (pointerInside.current || viewport.current?.contains(active))) {
        event.preventDefault();
        spacePressed.current = true;
        setSpace(true);
      }
      if (event.key === 'Alt' && !isTextControl(event.target) && pointerInside.current) {
        event.preventDefault();
        setAlt(true);
      }
    }
    function keyUp(event: KeyboardEvent) {
      if (event.code === 'Space' && spacePressed.current) {
        event.preventDefault();
        spacePressed.current = false;
        setSpace(false);
      }
      if (event.key === 'Alt') setAlt(false);
    }
    function blur() {
      spacePressed.current = false;
      setSpace(false);
      setAlt(false);
      setHover(undefined);
      clearGesture(true);
    }
    window.addEventListener('keydown', keyDown, true);
    window.addEventListener('keyup', keyUp, true);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', keyDown, true);
      window.removeEventListener('keyup', keyUp, true);
      window.removeEventListener('blur', blur);
    };
  });

  function local(event: PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  function clearGesture(cancel: boolean) {
    const current = gesture.current;
    if (!current) return;
    gesture.current = null;
    const element = viewport.current;
    if (element?.hasPointerCapture(current.pointer)) element.releasePointerCapture(current.pointer);
    if (cancel && current.type === 'edit' && !sameIds(current.initialIds, current.selection)) select(current.initialIds);
    if (cancel && current.type === 'pan') setView(current.view);
    setPreview(undefined);
    setMarquee(undefined);
    setPanning(false);
  }

  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    if (gesture.current || (event.button !== 0 && event.button !== 1)) return;
    const origin = local(event);
    const start = { pointer: event.pointerId, view, origin, initialIds: ids };
    const target = event.target as Element;
    const control = target.closest('[data-widget-handle]')?.getAttribute('data-widget-handle') as Handle | 'rotate' | undefined;
    const hit = hitLayer(target);
    const clicked = event.shiftKey ? hit : selectedAncestor(widget.layers, hit, ids);
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    if (event.button === 1 || spacePressed.current) {
      gesture.current = { ...start, type: 'pan' };
      setPanning(true);
    } else if (!control && !clicked) {
      gesture.current = { ...start, type: 'marquee', extend: event.shiftKey };
    } else {
      const alreadySelected = !!clicked && ids.includes(clicked);
      const selection = !clicked || alreadySelected ? ids : event.shiftKey ? [...ids, clicked] : [clicked];
      if (!sameIds(selection, ids)) select(selection);
      const active = roots(world, selection).filter(layer => editable(layer.id));
      const activeFrame = selectionFrame(active);
      if (!activeFrame || (clicked && !editable(clicked))) {
        if (alreadySelected && event.shiftKey) select(ids.filter(id => id !== clicked));
        return;
      }
      const activeIds = active.map(layer => layer.id);
      const bounds = selectionFrame(active.map(layer => ({ ...layer, ...layerBounds(layer), rotation: 0 })))!;
      const parents = new Set(active.map(layer => layer.parent));
      const peers = world.filter(layer => !activeIds.includes(layer.id) && parents.has(layer.parent)).map(layerBounds);
      if (parents.has(undefined)) peers.push(canvas);
      gesture.current = { ...start, type: 'edit', mode: control === 'rotate' ? 'rotate' : control ? 'resize' : 'move',
        handle: control === 'rotate' ? undefined : control, frame: activeFrame, bounds, peers, layout, world, widget,
        ids: activeIds, selection, clicked, toggle: alreadySelected && event.shiftKey,
        copy: !control && event.altKey,
      };
    }
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function edited(current: Edit, start: Point, point: Point, shift: boolean): Preview {
    const { frame, peers } = current;
    let delta = difference(point, start);
    const tolerance = 5 / current.view.scale;
    if (current.mode === 'rotate') {
      const pivot = center(frame);
      let angle = turn(start, point, pivot);
      if (shift) angle = Math.round((frame.rotation + angle) / 15) * 15 - frame.rotation;
      return { widget: transformLayers(current.widget, current.layout, current.world, current.ids,
        { type: 'rotate', pivot, angle }), ids: current.selection };
    }
    if (current.mode === 'resize') {
      const handle = current.handle!;
      if (snap) delta = alignResize(frame, delta, handle, peers, grid, tolerance);
      const next = transformLayers(current.widget, current.layout, current.world, current.ids,
        { type: 'resize', frame, handle, delta, ratio: keepRatio || shift });
      return { widget: next, ids: current.selection, peers };
    }
    const aligned = alignDrag(current.bounds, delta, peers, snap ? grid : 0, snap ? tolerance : .5);
    if (snap) delta = aligned.delta;
    if (current.copy) {
      const clone = current.clone ??= duplicateLayers(current.widget, current.ids, 0);
      const replaceIds = new Map(current.ids.map((id, index) => [id, clone.ids[index]]));
      const forCopy = (layers: Layer[]) => [...layers, ...layers.flatMap(layer => {
        const id = replaceIds.get(layer.id);
        return id ? [{ ...layer, id }] : [];
      })];
      const next = moveWithFlow(clone.widget, forCopy(current.layout), forCopy(current.world), clone.ids, delta,
        current.clicked && replaceIds.get(current.clicked));
      return { widget: next, ids: clone.ids, peers };
    }
    return { widget: moveWithFlow(current.widget, current.layout, current.world, current.ids, delta, current.clicked),
      ids: current.selection, peers };
  }

  function updateGesture(event: PointerEvent<HTMLDivElement>, end: boolean) {
    const current = gesture.current;
    if (!current) {
      if (!end) { setHover(hitLayer(event.target)); setAlt(event.altKey); }
      return;
    }
    if (event.pointerId !== current.pointer) return;
    const cursor = local(event);
    const from = canvasPoint(current.view, current.origin);
    const to = canvasPoint(current.view, cursor);
    const delta = difference(cursor, current.origin);
    const moved = Math.hypot(delta.x, delta.y) >= dragThreshold;
    if (current.type === 'pan') setView({ ...current.view, x: current.view.x + delta.x, y: current.view.y + delta.y });
    else if (current.type === 'marquee') {
      const rect = rectBetween(from, to);
      const picked = moved ? marqueeIds(world, rect, canvas) : [];
      const selectedIds = current.extend ? [...new Set([...current.initialIds, ...picked])] : picked;
      if (end) select(selectedIds);
      else setMarquee(moved ? { rect, ids: selectedIds } : undefined);
    } else {
      const next = moved ? edited(current, from, to, event.shiftKey) : undefined;
      if (!end) setPreview(next);
      else if (next && next.widget !== current.widget) commit(next.widget, next.ids);
      else if (!moved && current.toggle) select(current.selection.filter(id => id !== current.clicked));
    }
    if (end) clearGesture(false);
  }

  const unit = 1 / view.scale;
  const patternStep = grid * Math.max(1, Math.ceil(5 / (grid * view.scale)));
  const handleWidth = frame ? Math.max(frame.w, 24 * unit) : 0;
  const handleHeight = frame ? Math.max(frame.h, 24 * unit) : 0;
  const rotationTop = frame ? center(frame).y - handleHeight / 2 - 24 * unit : 0;
  return <section className="widget-canvas-editor" aria-label="Холст виджета">
    <div className="widget-canvas-tools" role="group" aria-label="Настройки холста">
      <div className="widget-canvas-tool-group">
        <output title="Масштаб">{Math.round(view.scale * 100)}%</output>
        <button type="button" className="button" title="Масштаб 100%" onClick={() => setView(centered(size, widget, 1))}>100%</button>
        <button type="button" className="button" onClick={() => setView(null)}>Вписать</button>
      </div>
      <div className="widget-canvas-tool-group">
        <button type="button" className="button" aria-pressed={showGrid} onClick={() => setShowGrid(!showGrid)}>Сетка</button>
        <label className="widget-canvas-grid-step"><input type="number" min="1" max="512" step="1" value={gridInput}
          aria-label="Шаг сетки, пиксели" onChange={event => setGridInput(event.target.value)}
          onBlur={() => setGridInput(String(grid))} /> px</label>
        <button type="button" className="button" title="Привязка к сетке и направляющим" aria-pressed={snap}
          onClick={() => setSnap(!snap)}>Привязка</button>
      </div>
      <div className="widget-canvas-tool-group">
        <button type="button" className="button" title="Сохранять пропорции при изменении размера (Shift)"
          aria-pressed={keepRatio} onClick={() => setKeepRatio(!keepRatio)}>Пропорции</button>
        <label>Фон <select aria-label="Фон рабочего холста" value={backdrop}
          onChange={event => setBackdrop(event.target.value as Backdrop)}>
          <option value="checker">Шахматный</option>
          <option value="light">Светлый</option>
          <option value="dark">Тёмный</option>
        </select></label>
      </div>
    </div>
    <div ref={viewport} className="widget-canvas-viewport" data-pan={panning ? 'active' : space ? 'ready' : undefined}
      tabIndex={0} aria-label="Рабочая область виджета" onPointerDown={pointerDown}
      onPointerMove={event => updateGesture(event, false)} onPointerUp={event => updateGesture(event, true)}
      onPointerCancel={event => { if (event.pointerId === gesture.current?.pointer) clearGesture(true); }}
      onLostPointerCapture={event => { if (event.pointerId === gesture.current?.pointer) clearGesture(true); }}
      onPointerEnter={() => { pointerInside.current = true; }}
      onPointerLeave={() => { pointerInside.current = false; setHover(undefined); }}
      onAuxClick={event => { if (event.button === 1) event.preventDefault(); }}>
      <div className="widget-canvas-sheet" data-backdrop={backdrop} style={{ width: widget.width, height: widget.height,
        transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
        backgroundSize: `${20 * unit}px ${20 * unit}px` }}>
        <WidgetView widget={display} metrics={metrics} monitoring={monitoring} editing />
      </div>
      <svg className="widget-canvas-overlay" aria-hidden="true">
        <defs>
          <pattern id={patternId} width={patternStep} height={patternStep} patternUnits="userSpaceOnUse">
            <path d={`M0 ${patternStep}V0H${patternStep}`} className="widget-canvas-grid" vectorEffect="non-scaling-stroke" />
          </pattern>
        </defs>
        <g transform={`translate(${view.x} ${view.y}) scale(${view.scale})`}>
          {showGrid && <rect width={canvas.w} height={canvas.h} fill={`url(#${patternId})`} />}
          {selected.map(layer => <rect key={layer.id} x={layer.x} y={layer.y} width={layer.w} height={layer.h}
            className={movable.some(item => item.id === layer.id) ? 'widget-canvas-outline' : 'widget-canvas-outline locked'}
            transform={transformAttribute(layer)} vectorEffect="non-scaling-stroke" />)}
          {frame && !marquee && <g transform={transformAttribute(frame)} className="widget-canvas-handles">
            {movable.length > 1 && <rect x={frame.x} y={frame.y} width={frame.w} height={frame.h}
              vectorEffect="non-scaling-stroke" className="widget-canvas-outline combined" />}
            <line x1={center(frame).x} x2={center(frame).x} y1={frame.y} y2={rotationTop}
              vectorEffect="non-scaling-stroke" className="widget-canvas-outline" />
            <circle data-widget-handle="rotate" className="widget-canvas-handle rotate" cx={center(frame).x}
              cy={rotationTop} r={5 * unit} vectorEffect="non-scaling-stroke"><title>Повернуть (Shift для шага 15°)</title></circle>
            {handles.map(handle => {
              const axis = handleAxes(handle);
              const middle = center(frame);
              const x = middle.x + axis.x * handleWidth / 2;
              const y = middle.y + axis.y * handleHeight / 2;
              const cursor = Math.round((Math.atan2(axis.y, axis.x) * 180 / Math.PI + frame.rotation) / 45);
              return <rect key={handle} className="widget-canvas-handle" data-widget-handle={handle}
                x={x - 4 * unit} y={y - 4 * unit} width={8 * unit} height={8 * unit}
                style={{ cursor: cursors[(cursor % 4 + 4) % 4] + '-resize' }} vectorEffect="non-scaling-stroke">
                <title>Изменить размер (Shift сохраняет пропорции)</title>
              </rect>;
            })}
          </g>}
          {marquee && <rect x={marquee.rect.x} y={marquee.rect.y} width={marquee.rect.w} height={marquee.rect.h}
            className="widget-canvas-marquee" vectorEffect="non-scaling-stroke" />}
          {[...guides, ...measures].map(({ distance, ...line }, index) => {
            const vertical = line.x1 === line.x2;
            const dx = vertical ? 3 * unit : 0;
            const dy = vertical ? 0 : 3 * unit;
            return <g key={index}>
              <line {...line} vectorEffect="non-scaling-stroke" className="widget-canvas-guide" />
              {distance !== undefined && <>
                <path d={`M${line.x1 - dx} ${line.y1 - dy}l${2 * dx} ${2 * dy} M${line.x2 - dx} ${line.y2 - dy}l${2 * dx} ${2 * dy}`}
                  vectorEffect="non-scaling-stroke" className="widget-canvas-guide" />
                <text x={(line.x1 + line.x2) / 2 + (vertical ? 5 * unit : 0)}
                  y={(line.y1 + line.y2) / 2 + (vertical ? 4 * unit : -5 * unit)}
                  textAnchor={vertical ? 'start' : 'middle'} fontSize={12 * unit} strokeWidth={3 * unit}
                  className="widget-canvas-distance">{distance} px</text>
              </>}
            </g>;
          })}
        </g>
      </svg>
    </div>
  </section>;
}
