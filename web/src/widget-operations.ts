import { isContainer, kinds, type Layer, type Widget } from './widgets.ts';
import { layoutWidget, worldLayers } from './widget-layout.ts';
import type { Metrics, Monitoring } from './model.ts';

type Arrangement = 'align-left' | 'align-center' | 'align-right' | 'align-top' | 'align-middle' | 'align-bottom'
  | 'distribute-horizontal' | 'distribute-vertical';
export type LayerAction = 'delete' | 'copy' | 'paste' | 'duplicate' | 'rename' | 'up' | 'down' | 'group' | 'ungroup' | Arrangement;
export type LayerPlacement = 'before' | 'after' | 'inside';
type Data = { metrics?: Metrics | null; monitoring?: Monitoring };
type Result = { widget: Widget; ids: string[] };

function ancestors(layer: Layer, layers: Layer[]) {
  const result: Layer[] = [];
  let parent = layer.parent;
  while (parent && !result.some(item => item.id === parent)) {
    const item = layers.find(item => item.id === parent);
    if (!item) break;
    result.push(item);
    parent = item.parent;
  }
  return result;
}

export function roots(layers: Layer[], ids: string[]) {
  const selected = new Set(ids);
  return layers.filter(layer => selected.has(layer.id) && !ancestors(layer, layers).some(item => selected.has(item.id)));
}

export function layerName(layer: Layer) {
  return layer.name ?? (layer.text?.trim() || kinds[layer.kind]);
}

function branches(layers: Layer[], ids: string[]) {
  const selected = new Set(ids);
  return layers.filter(layer => selected.has(layer.id) || ancestors(layer, layers).some(item => selected.has(item.id)));
}

export function editable(layers: Layer[], id: string) {
  const layer = layers.find(item => item.id === id);
  return !!layer && !inheritedLock(layer, layers) && !layers.some(item => item.locked && ancestors(item, layers).includes(layer));
}

function changed(widget: Widget, layers: Layer[], ids: string[]): Result {
  return { widget: { ...widget, layers }, ids };
}

export function copyLayers(widget: Widget, ids: string[]): Layer[] {
  return structuredClone(branches(widget.layers, ids));
}

function inheritedLock(layer: Layer, layers: Layer[]) {
  return layer.locked || ancestors(layer, layers).some(item => item.locked);
}

function cloneLayers(widget: Widget, selected: Layer[], offset: number): Result {
  const keys = new Map(selected.map(layer => [layer.id, crypto.randomUUID()]));
  const ids: string[] = [];
  const layers = structuredClone(selected).map(layer => {
    const id = keys.get(layer.id)!;
    const clonedParent = layer.parent && keys.get(layer.parent);
    if (clonedParent) return { ...layer, id, parent: clonedParent };
    const parent = widget.layers.find(item => item.id === layer.parent && isContainer(item.kind));
    ids.push(id);
    return { ...layer, id, parent: parent && !inheritedLock(parent, widget.layers) ? parent.id : undefined,
      x: layer.x + offset, y: layer.y + offset };
  });
  return changed(widget, [...widget.layers, ...layers], ids);
}

export function duplicateLayers(widget: Widget, ids: string[], offset: number): Result {
  const selected = roots(widget.layers, ids).filter(layer => editable(widget.layers, layer.id));
  return selected.length ? cloneLayers(widget, branches(widget.layers, selected.map(layer => layer.id)), offset) : { widget, ids };
}

function rotate(x: number, y: number, angle: number) {
  const radians = angle * Math.PI / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return { x: x * cos - y * sin, y: x * sin + y * cos };
}

function positions(widget: Widget, { metrics, monitoring }: Data = {}) {
  const layout = (value: Widget) => worldLayers(layoutWidget(value, undefined, undefined, metrics, monitoring));
  const visible = layout(widget);
  if (visible.length === widget.layers.length) return new Map(visible.map(layer => [layer.id, layer]));
  const withoutHiding = { ...widget, layers: widget.layers.map(layer => layer.hidden ? { ...layer, hidden: false } : layer) };
  return new Map([...layout(withoutHiding), ...visible].map(layer => [layer.id, layer]));
}

function relativeTo(layer: Layer, rendered: Layer, parent?: Layer): Layer {
  const angle = (rendered.rotation ?? 0) - (parent?.rotation ?? 0);
  const rotation = angle || undefined;
  if (!parent) return { ...layer, parent: undefined, x: Math.round(rendered.x), y: Math.round(rendered.y), rotation };
  const local = rotate(rendered.x - parent.x + (rendered.w - parent.w) / 2,
    rendered.y - parent.y + (rendered.h - parent.h) / 2, -(parent.rotation ?? 0));
  return { ...layer, parent: parent.id, rotation,
    x: Math.round(local.x + (parent.w - rendered.w) / 2 - (parent.paddingLeft ?? 0)),
    y: Math.round(local.y + (parent.h - rendered.h) / 2 - (parent.paddingTop ?? 0)) };
}

function bounds(layer: Layer) {
  const { x, y, w, h } = layer;
  const axis = rotate(1, 0, layer.rotation ?? 0);
  const halfWidth = (w * Math.abs(axis.x) + h * Math.abs(axis.y)) / 2;
  const halfHeight = (w * Math.abs(axis.y) + h * Math.abs(axis.x)) / 2;
  return { left: x + w / 2 - halfWidth, right: x + w / 2 + halfWidth,
    top: y + h / 2 - halfHeight, bottom: y + h / 2 + halfHeight };
}

function group(widget: Widget, selected: Layer[], data?: Data): Result {
  const { layers } = widget;
  const paths = selected.map(layer => [layer, ...ancestors(layer, layers)]);
  const parent = paths[0].slice(1).find(item => paths.every(path => path.includes(item)));
  const lookup = positions(widget, data);
  const local = selected.map(layer => relativeTo(layer, lookup.get(layer.id) ?? layer, parent && lookup.get(parent.id)));
  const edges = local.map(layer => {
    const effective = lookup.get(layer.id) ?? layer;
    return bounds({ ...layer, w: effective.w, h: effective.h });
  });
  const x = Math.floor(Math.min(...edges.map(box => box.left)));
  const y = Math.floor(Math.min(...edges.map(box => box.top)));
  const container: Layer = { id: crypto.randomUUID(), kind: 'group', open: [], color: '#ffffff', parent: parent?.id, x, y,
    w: Math.max(1, Math.min(8192, Math.ceil(Math.max(...edges.map(box => box.right))) - x)),
    h: Math.max(1, Math.min(8192, Math.ceil(Math.max(...edges.map(box => box.bottom))) - y)) };
  const children = local.map(layer => ({ ...layer, parent: container.id, x: layer.x - x, y: layer.y - y }));
  const anchors = paths.map(path => parent ? path[path.indexOf(parent) - 1] : path.at(-1));
  const index = Math.max(...anchors.map(layer => layer ? layers.indexOf(layer) : -1));
  return changed(widget, layers.flatMap((layer, i) => [
    ...(selected.includes(layer) ? [] : [layer]), ...(i === index ? [container, ...children] : []),
  ]), [container.id]);
}

function ungroup(widget: Widget, selected: Layer[], ids: string[], data?: Data): Result {
  const { layers } = widget;
  const containers = new Set(selected.filter(layer => isContainer(layer.kind)).map(layer => layer.id));
  if (!containers.size) return { widget, ids };
  const lookup = positions(widget, data);
  const extracted = new Map<string, Layer[]>();
  const selection = new Set(ids);
  for (const layer of layers) {
    if (!layer.parent || !containers.has(layer.parent)) continue;
    const formerParent = layers.find(item => item.id === layer.parent)!;
    const destination = formerParent.parent ? lookup.get(formerParent.parent) : undefined;
    const local = relativeTo(layer, lookup.get(layer.id) ?? layer, destination);
    const siblings = extracted.get(formerParent.id) ?? [];
    siblings.push({ ...local, hidden: formerParent.hidden || local.hidden });
    extracted.set(formerParent.id, siblings);
    selection.add(layer.id);
  }
  const next = layers.flatMap(layer => containers.has(layer.id) ? extracted.get(layer.id) ?? [] :
    layer.parent && containers.has(layer.parent) ? [] : [layer]);
  return changed(widget, next, next.filter(layer => selection.has(layer.id)).map(layer => layer.id));
}

export function moveLayers(widget: Widget, ids: string[], targetId: string | undefined, placement: LayerPlacement, data?: Data): Result {
  const { layers } = widget;
  const selected = roots(layers, ids).filter(layer => editable(layers, layer.id));
  if (!selected.length) return { widget, ids };
  const moving = new Set(selected.map(layer => layer.id));
  const target = layers.find(layer => layer.id === targetId);
  if ((targetId && !target) || (target && branches(layers, [...moving]).includes(target))) return { widget, ids };
  if (placement === 'inside' && target && !isContainer(target.kind)) return { widget, ids };
  const parentId = placement === 'inside' ? targetId : target?.parent;
  const parent = layers.find(layer => layer.id === parentId);
  if (parent && inheritedLock(parent, layers)) return { widget, ids };
  const remaining = layers.filter(layer => !moving.has(layer.id));
  let index = remaining.length;
  if (target && placement !== 'inside') index = remaining.indexOf(target) + (placement === 'after' ? 1 : 0);
  const world = selected.some(layer => layer.parent !== parentId) ? positions(widget, data) : undefined;
  remaining.splice(index, 0, ...selected.map(layer => layer.parent === parentId ? layer :
    relativeTo(layer, world?.get(layer.id) ?? layer, parentId ? world?.get(parentId) ?? parent : undefined)));
  return remaining.every((layer, index) => layer === layers[index]) ? { widget, ids } : changed(widget, remaining, ids);
}

function reorder(widget: Widget, selected: Layer[], up: boolean) {
  const ids = new Set(selected.map(layer => layer.id));
  const next = [...widget.layers];
  const siblingIndexes = new Map<string | undefined, number[]>();
  next.forEach((layer, index) => {
    const siblings = siblingIndexes.get(layer.parent) ?? [];
    siblings.push(index);
    siblingIndexes.set(layer.parent, siblings);
  });
  for (const siblings of siblingIndexes.values()) {
    const order = up ? [...siblings].reverse() : siblings;
    order.forEach((index, i) => {
      const neighbor = order[i - 1];
      if (i > 0 && ids.has(next[index].id) && !ids.has(next[neighbor].id)) {
        [next[index], next[neighbor]] = [next[neighbor], next[index]];
      }
    });
  }
  return next.every((layer, i) => layer === widget.layers[i]) ? widget : { ...widget, layers: next };
}

export function movableLayers(widget: Widget, ids: string[]) {
  const { layers } = widget;
  return roots(layers, ids).filter(layer => {
    if (layer.hidden || !editable(layers, layer.id)) return false;
    const parents = ancestors(layer, layers);
    return !parents.some(item => item.hidden) && (parents.length === 0 || parents[0].kind === 'group');
  });
}

function translate(widget: Widget, selected: Layer[], offset: (layer: Layer) => { x: number; y: number }) {
  const changes = new Map<string, Layer>();
  for (const layer of selected) {
    const { x, y } = offset(layer);
    const angle = ancestors(layer, widget.layers).reduce((sum, item) => sum + (item.rotation ?? 0), 0);
    const local = rotate(x, y, -angle);
    const dx = Math.round(local.x);
    const dy = Math.round(local.y);
    if (dx || dy) changes.set(layer.id, { ...layer, x: layer.x + dx, y: layer.y + dy });
  }
  return changes.size ? { ...widget, layers: widget.layers.map(layer => changes.get(layer.id) ?? layer) } : widget;
}

export function nudge(widget: Widget, ids: string[], dx: number, dy: number): Widget {
  return translate(widget, movableLayers(widget, ids), () => ({ x: dx, y: dy }));
}

function arrange(widget: Widget, ids: string[], action: Arrangement, data?: Data) {
  const selected = movableLayers(widget, ids);
  const distribute = action === 'distribute-horizontal' || action === 'distribute-vertical';
  if (selected.length < (distribute ? 3 : 2)) return widget;
  const horizontal = ['align-left', 'align-center', 'align-right', 'distribute-horizontal'].includes(action);
  const world = positions(widget, data);
  const ranges = selected.map(layer => {
    const box = bounds(world.get(layer.id) ?? layer);
    return { id: layer.id, start: horizontal ? box.left : box.top, end: horizontal ? box.right : box.bottom };
  });
  const min = Math.min(...ranges.map(range => range.start));
  const max = Math.max(...ranges.map(range => range.end));
  const offsets = new Map<string, number>();
  if (distribute) {
    const gap = (max - min - ranges.reduce((sum, range) => sum + range.end - range.start, 0)) / (ranges.length - 1);
    let start = min;
    for (const range of ranges.sort((a, b) => a.start - b.start)) {
      offsets.set(range.id, start - range.start);
      start += range.end - range.start + gap;
    }
  } else {
    for (const range of ranges) {
      const offset = action === 'align-left' || action === 'align-top' ? min - range.start :
        action === 'align-right' || action === 'align-bottom' ? max - range.end : (min + max - range.start - range.end) / 2;
      offsets.set(range.id, offset);
    }
  }
  return translate(widget, selected, layer => horizontal ? { x: offsets.get(layer.id) ?? 0, y: 0 } :
    { x: 0, y: offsets.get(layer.id) ?? 0 });
}

export function runAction(widget: Widget, ids: string[], action: LayerAction, clipboard?: Layer[], data?: Data): Result {
  if (action === 'duplicate') return duplicateLayers(widget, ids, 10);
  if (action === 'paste' && clipboard?.length) return cloneLayers(widget, clipboard, 10);
  if (action === 'align-left' || action === 'align-center' || action === 'align-right' || action === 'align-top' ||
    action === 'align-middle' || action === 'align-bottom' || action === 'distribute-horizontal' || action === 'distribute-vertical') {
    return { widget: arrange(widget, ids, action, data), ids };
  }
  const { layers } = widget;
  const selected = roots(layers, ids).filter(layer => editable(layers, layer.id));
  if (action === 'group' && selected.length) return group(widget, selected, data);
  if (action === 'ungroup') return ungroup(widget, selected, ids, data);
  if (action === 'up' || action === 'down') return { widget: reorder(widget, selected, action === 'up'), ids };
  if (action === 'delete' && selected.length) {
    const removed = new Set(branches(layers, selected.map(layer => layer.id)).map(layer => layer.id));
    return changed(widget, layers.filter(layer => !removed.has(layer.id)), ids.filter(id => !removed.has(id)));
  }
  return { widget, ids };
}
