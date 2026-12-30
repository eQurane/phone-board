import type { Rect } from './model.ts';
import { layerIndex, type Layer, type Widget } from './widgets.ts';

export type Point = { x: number; y: number };
export type CanvasView = Point & { scale: number };

export function canvasPoint(view: CanvasView, point: Point): Point {
  return { x: (point.x - view.x) / view.scale, y: (point.y - view.y) / view.scale };
}

export function zoomAt(view: CanvasView, point: Point, scale: number): CanvasView {
  const origin = canvasPoint(view, point);
  return { x: point.x - origin.x * scale, y: point.y - origin.y * scale, scale };
}

export function rotate(point: Point, degrees: number): Point {
  const radians = degrees * Math.PI / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return { x: point.x * cos - point.y * sin, y: point.x * sin + point.y * cos };
}

export type Frame = Rect & { rotation: number };
export type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
type Transform = { type: 'move'; delta: Point }
  | { type: 'resize'; delta: Point; frame: Frame; handle: Handle; ratio: boolean }
  | { type: 'rotate'; pivot: Point; angle: number };

export function center(rect: Rect): Point {
  return { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
}

function sum(a: Point, b: Point): Point {
  return { x: a.x + b.x, y: a.y + b.y };
}

export function difference(a: Point, b: Point): Point {
  return { x: a.x - b.x, y: a.y - b.y };
}

export function turn(start: Point, point: Point, pivot: Point): number {
  const from = difference(start, pivot);
  const to = difference(point, pivot);
  return (Math.atan2(to.y, to.x) - Math.atan2(from.y, from.x)) * 180 / Math.PI;
}

export function handleAxes(handle: Handle): Point {
  return { x: handle.includes('e') ? 1 : handle.includes('w') ? -1 : 0,
    y: handle.includes('s') ? 1 : handle.includes('n') ? -1 : 0 };
}

function constrain(value: number, min: number, max: number) {
  return Math.max(min, Math.min(value, max));
}

// A free layer fills from its offset to the far edge. Preserve the measured
// size on axes whose offset changes during a rigid transform.
export function keepSize(layer: Layer, rendered: Layer, width = true, height = true): Layer {
  const dimension = (n: number) => constrain(Math.round(n), 1, 8192);
  return { ...layer,
    ...(width && layer.widthMode === 'fill' && { widthMode: 'fixed' as const, w: dimension(rendered.w) }),
    ...(height && layer.heightMode === 'fill' && { heightMode: 'fixed' as const, h: dimension(rendered.h) }),
  };
}

function scaledSize(layer: Layer, w: number, h: number, sx: number, sy: number, rotation: number) {
  const width = rotate({ x: 1, y: 0 }, rotation);
  const height = rotate({ x: 0, y: 1 }, rotation);
  return {
    w: Math.round(constrain(w * Math.hypot(width.x * sx, width.y * sy), Math.max(1, layer.minW ?? 1), layer.maxW ?? 8192)),
    h: Math.round(constrain(h * Math.hypot(height.x * sx, height.y * sy), Math.max(1, layer.minH ?? 1), layer.maxH ?? 8192)),
  };
}

function scaleGroupContents(layers: Layer[], before: Layer[], calculated: Map<string, Layer>) {
  const groups = layers.flatMap((layer, index) => {
    const original = before[index];
    const actual = calculated.get(layer.id);
    if (layer.kind !== 'group' || !actual || layer === original) return [];
    const w = layer.widthMode && layer.widthMode !== 'fixed' ? actual.w : layer.w;
    const h = layer.heightMode && layer.heightMode !== 'fixed' ? actual.h : layer.h;
    return w !== actual.w || h !== actual.h ? [{ layer, actual, w, h }] : [];
  });
  if (!groups.length) return layers;
  const branches = new Map<string, Layer[]>();
  const resized = new Map<string, Layer>();
  for (const layer of before) {
    if (!layer.parent) continue;
    const siblings = branches.get(layer.parent) ?? [];
    siblings.push(layer);
    branches.set(layer.parent, siblings);
  }
  function scale(parent: Layer, previous: Layer, size: { w: number; h: number }) {
    const padX = (parent.paddingLeft ?? 0) + (parent.paddingRight ?? 0);
    const padY = (parent.paddingTop ?? 0) + (parent.paddingBottom ?? 0);
    const sx = previous.w > padX ? Math.max(0, size.w - padX) / (previous.w - padX) : 1;
    const sy = previous.h > padY ? Math.max(0, size.h - padY) / (previous.h - padY) : 1;
    if (sx === 1 && sy === 1) return;
    for (const child of branches.get(parent.id) ?? []) {
      const actual = calculated.get(child.id) ?? child;
      const { w, h } = scaledSize(child, actual.w, actual.h, sx, sy, child.rotation ?? 0);
      const x = Math.round((child.x + actual.w / 2) * sx - w / 2);
      const y = Math.round((child.y + actual.h / 2) * sy - h / 2);
      const font = child.font && Math.round(constrain(child.font * Math.min(sx, sy), 1, 8192));
      resized.set(child.id, { ...child, x, y, w, h, ...(font && { font }) });
      if (child.kind === 'group') scale(child, actual, { w, h });
    }
  }
  for (const group of groups) scale(group.layer, group.actual, group);
  return resized.size ? layers.map(layer => resized.get(layer.id) ?? layer) : layers;
}

function resizeFrame(frame: Frame, handle: Handle, delta: Point, ratio: boolean, layers: Layer[]): Frame {
  const layer = layers.length === 1 ? layers[0] : undefined;
  const axis = handleAxes(handle);
  const local = rotate(delta, -frame.rotation);
  let w = frame.w + axis.x * local.x;
  let h = frame.h + axis.y * local.y;
  if (ratio) {
    const horizontal = w / frame.w;
    const vertical = h / frame.h;
    const factor = Math.abs(horizontal - 1) >= Math.abs(vertical - 1) ? horizontal : vertical;
    let min = 0;
    let max = Infinity;
    for (const item of layers) {
      const width = Math.max(1,item.w);
      const height = Math.max(1,item.h);
      min = Math.max(min, (item.minW ?? 1) / width, (item.minH ?? 1) / height);
      max = Math.min(max, (item.maxW ?? 8192) / width, (item.maxH ?? 8192) / height);
    }
    const bounded = constrain(factor,min,max);
    w = frame.w * bounded;
    h = frame.h * bounded;
  } else {
    w = axis.x ? constrain(w, layer?.minW ?? 1, layer?.maxW ?? (layer ? 8192 : Infinity)) : frame.w;
    h = axis.y ? constrain(h, layer?.minH ?? 1, layer?.maxH ?? (layer ? 8192 : Infinity)) : frame.h;
  }
  const position = sum(center(frame), rotate({ x: axis.x * (w - frame.w) / 2, y: axis.y * (h - frame.h) / 2 }, frame.rotation));
  return { x: position.x - w / 2, y: position.y - h / 2, w, h, rotation: frame.rotation };
}

export function transformLayers(widget: Widget, layout: Layer[], world: Layer[], ids: string[], transform: Transform): Widget {
  const selected = new Set(ids);
  const positions = new Map(world.map(layer => [layer.id, layer]));
  const calculated = new Map(layout.map(layer => [layer.id, layer]));
  const resized = transform.type === 'resize'
    ? resizeFrame(transform.frame, transform.handle, transform.delta, transform.ratio,
      layout.filter(layer => selected.has(layer.id)))
    : undefined;
  let layers = widget.layers.map(layer => {
    if (!selected.has(layer.id)) return layer;
    const position = positions.get(layer.id);
    const actual = calculated.get(layer.id);
    if (!position || !actual) return layer;
    const parent = layer.parent ? positions.get(layer.parent) : undefined;
    const parentAngle = parent?.rotation ?? 0;
    const flows = parent?.kind === 'row' || parent?.kind === 'column';
    if (transform.type === 'resize' && resized) {
      const { frame } = transform;
      const scaleX = resized.w / frame.w;
      const scaleY = resized.h / frame.h;
      const oldCenter = center(position);
      const offset = rotate(difference(oldCenter, center(frame)), -frame.rotation);
      const newCenter = sum(center(resized), rotate({ x: offset.x * scaleX, y: offset.y * scaleY }, frame.rotation));
      const axis = handleAxes(transform.handle);
      const { w, h } = ids.length === 1 ? {
        w: axis.x || transform.ratio ? Math.max(1, Math.round(resized.w)) : actual.w,
        h: axis.y || transform.ratio ? Math.max(1, Math.round(resized.h)) : actual.h,
      }
        : scaledSize(layer, actual.w, actual.h, scaleX, scaleY, (position.rotation ?? 0) - frame.rotation);
      const local = rotate(difference(newCenter, oldCenter), -parentAngle);
      const x = flows ? layer.x : layer.x + Math.round(local.x - (w - actual.w) / 2);
      const y = flows ? layer.y : layer.y + Math.round(local.y - (h - actual.h) / 2);
      if (x === layer.x && y === layer.y && w === actual.w && h === actual.h) return layer;
      return { ...layer, x, y,
        ...(w !== actual.w && { w, ...(layer.widthMode && { widthMode: 'fixed' as const }) }),
        ...(h !== actual.h && { h, ...(layer.heightMode && { heightMode: 'fixed' as const }) }),
      };
    }
    if (transform.type === 'resize') return layer;
    let rotation = layer.rotation;
    let movement: Point;
    if (transform.type === 'rotate') {
      if (!transform.angle) return layer;
      rotation = ((layer.rotation ?? 0) + transform.angle) % 360;
      const offset = difference(center(position), transform.pivot);
      movement = difference(rotate(offset, transform.angle), offset);
    } else movement = transform.delta;
    const delta = rotate(movement, -parentAngle);
    const x = flows ? layer.x : layer.x + Math.round(delta.x);
    const y = flows ? layer.y : layer.y + Math.round(delta.y);
    if (x === layer.x && y === layer.y && rotation === layer.rotation) return layer;
    const sized = transform.type === 'rotate' ? keepSize(layer, actual, x !== layer.x, y !== layer.y) : layer;
    return { ...sized, x, y, ...(rotation !== layer.rotation && { rotation }) };
  });
  if (transform.type === 'resize') layers = scaleGroupContents(layers, widget.layers, calculated);
  return layers.every((layer, index) => layer === widget.layers[index]) ? widget : { ...widget, layers };
}

export type Segment = { x1: number; y1: number; x2: number; y2: number; distance?: number };

function anchors(rect: Rect, axis: 'x' | 'y') {
  const start = rect[axis];
  const size = axis === 'x' ? rect.w : rect.h;
  return [start, start + size / 2, start + size];
}

function nearestGuide(values: number[], targets: Rect[], axis: 'x' | 'y', tolerance: number) {
  let match: { offset: number; at: number; target: Rect } | undefined;
  for (const target of targets) {
    for (const at of anchors(target, axis)) {
      for (const value of values) {
        const offset = at - value;
        if (Math.abs(offset) <= tolerance && (!match || Math.abs(match.offset) > Math.abs(offset))) {
          match = { offset, at, target };
        }
      }
    }
  }
  return match;
}

function gridOffset(value: number, grid: number) {
  return grid > 0 ? Math.round(value / grid) * grid - value : 0;
}

function guideLines(frame: Rect, x?: ReturnType<typeof nearestGuide>, y?: ReturnType<typeof nearestGuide>): Segment[] {
  const guides: Segment[] = [];
  if (x) guides.push({ x1: x.at, y1: Math.min(frame.y, x.target.y), x2: x.at,
    y2: Math.max(frame.y + frame.h, x.target.y + x.target.h) });
  if (y) guides.push({ x1: Math.min(frame.x, y.target.x), y1: y.at,
    x2: Math.max(frame.x + frame.w, y.target.x + y.target.w), y2: y.at });
  return guides;
}

export function alignDrag(frame: Rect, delta: Point, targets: Rect[], grid: number, tolerance: number) {
  const moved = { ...frame, x: frame.x + delta.x, y: frame.y + delta.y };
  const x = nearestGuide(anchors(moved, 'x'), targets, 'x', tolerance);
  const y = nearestGuide(anchors(moved, 'y'), targets, 'y', tolerance);
  const adjustX = x?.offset ?? gridOffset(moved.x, grid);
  const adjustY = y?.offset ?? gridOffset(moved.y, grid);
  return { delta: { x: delta.x + adjustX, y: delta.y + adjustY },
    guides: guideLines({ ...moved, x: moved.x + adjustX, y: moved.y + adjustY }, x, y) };
}

export function alignResize(frame: Frame, delta: Point, handle: Handle, targets: Rect[], grid: number, tolerance: number): Point {
  const axis = handleAxes(handle);
  const local = rotate(delta, -frame.rotation);
  const dragged = sum(center(frame), rotate({
    x: axis.x * frame.w / 2 + (axis.x ? local.x : 0),
    y: axis.y * frame.h / 2 + (axis.y ? local.y : 0),
  }, frame.rotation));
  const x = nearestGuide([dragged.x], targets, 'x', tolerance)?.offset;
  const y = nearestGuide([dragged.y], targets, 'y', tolerance)?.offset;
  if (axis.x && axis.y) return sum(delta, { x: x ?? gridOffset(dragged.x, grid), y: y ?? gridOffset(dragged.y, grid) });
  const direction = rotate(axis, frame.rotation);
  const projected = [Math.abs(direction.x) > .00001 && x !== undefined ? x / direction.x : Infinity,
    Math.abs(direction.y) > .00001 && y !== undefined ? y / direction.y : Infinity];
  const nearest = Math.abs(projected[0]) < Math.abs(projected[1]) ? projected[0] : projected[1];
  const dominant = Math.abs(direction.x) > Math.abs(direction.y) ? 'x' : 'y';
  const adjust = Math.abs(nearest) <= tolerance ? nearest : gridOffset(dragged[dominant], grid) / direction[dominant];
  return sum(delta, { x: adjust * direction.x, y: adjust * direction.y });
}

export function rectBetween(start: Point, end: Point): Rect {
  return { x: Math.min(start.x, end.x), y: Math.min(start.y, end.y),
    w: Math.abs(end.x - start.x), h: Math.abs(end.y - start.y) };
}

export function layerBounds(layer: Layer): Rect {
  const radians = (layer.rotation ?? 0) * Math.PI / 180;
  const sin = Math.abs(Math.sin(radians));
  const cos = Math.abs(Math.cos(radians));
  const w = layer.w * cos + layer.h * sin;
  const h = layer.w * sin + layer.h * cos;
  const middle = center(layer);
  return { x: middle.x - w / 2, y: middle.y - h / 2, w, h };
}

export function selectionFrame(layers: Layer[]): Frame | undefined {
  if (!layers.length) return undefined;
  if (layers.length === 1) {
    const [layer] = layers;
    return { x: layer.x - (layer.w < 1 ? (1 - layer.w) / 2 : 0), y: layer.y - (layer.h < 1 ? (1 - layer.h) / 2 : 0),
      w: Math.max(1, layer.w), h: Math.max(1, layer.h), rotation: layer.rotation ?? 0 };
  }
  let x = Infinity;
  let y = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const layer of layers) {
    const bounds = layerBounds(layer);
    x = Math.min(x, bounds.x);
    y = Math.min(y, bounds.y);
    right = Math.max(right, bounds.x + bounds.w);
    bottom = Math.max(bottom, bounds.y + bounds.h);
  }
  return { x, y, w: Math.max(1, right - x), h: Math.max(1, bottom - y), rotation: 0 };
}

function intersection(a: Rect, b: Rect): Rect | undefined {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const w = Math.min(a.x + a.w, b.x + b.w) - x;
  const h = Math.min(a.y + a.h, b.y + b.h) - y;
  return w > 0 && h > 0 ? { x, y, w, h } : undefined;
}

function contains(outer: Rect, inner: Rect) {
  const epsilon = 1e-8;
  return inner.x >= outer.x - epsilon && inner.y >= outer.y - epsilon &&
    inner.x + inner.w <= outer.x + outer.w + epsilon && inner.y + inner.h <= outer.y + outer.h + epsilon;
}

export function marqueeIds(layers: Layer[], box: Rect, canvas?: Rect): string[] {
  const { ancestors } = layerIndex(layers);
  const candidates = layers.filter(layer => {
    let bounds: Rect | undefined = layerBounds(layer);
    if (canvas) bounds = intersection(bounds, canvas);
    for (const parent of ancestors(layer)) {
      if (bounds && parent.clip) bounds = intersection(bounds, layerBounds(parent));
    }
    return bounds && contains(box, bounds);
  });
  const included = new Set(candidates.map(layer => layer.id));
  return candidates.filter(layer => !ancestors(layer).some(parent => included.has(parent.id))).map(layer => layer.id);
}

export function measureGap(from: Rect, to: Rect, inside = contains(to, from)): Segment[] {
  const lines: Segment[] = [];
  function horizontal(x1: number, x2: number, y: number) {
    if (x2 > x1) lines.push({ x1, y1: y, x2, y2: y, distance: Math.round(x2 - x1) });
  }
  function vertical(y1: number, y2: number, x: number) {
    if (y2 > y1) lines.push({ x1: x, y1, x2: x, y2, distance: Math.round(y2 - y1) });
  }
  const a = center(from);
  if (inside) {
    horizontal(to.x, from.x, a.y);
    horizontal(from.x + from.w, to.x + to.w, a.y);
    vertical(to.y, from.y, a.x);
    vertical(from.y + from.h, to.y + to.h, a.x);
  } else {
    const left = Math.max(from.x, to.x);
    const right = Math.min(from.x + from.w, to.x + to.w);
    const top = Math.max(from.y, to.y);
    const bottom = Math.min(from.y + from.h, to.y + to.h);
    const x = left <= right ? (left + right) / 2 : a.x;
    const y = top <= bottom ? (top + bottom) / 2 : a.y;
    horizontal(from.x + from.w, to.x, y);
    horizontal(to.x + to.w, from.x, y);
    vertical(from.y + from.h, to.y, x);
    vertical(to.y + to.h, from.y, x);
  }
  return lines;
}
