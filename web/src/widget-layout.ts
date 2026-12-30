import { defaultMonitoring, monitoringRule, type Metrics, type Monitoring } from './model.ts';
import { isContainer, presentation, widgetReading, type Alignment, type Layer, type Widget } from './widgets.ts';

export function widgetViewport(widget: Widget, width = widget.width, height = widget.height) {
  if (widget.mode === 'responsive') {
    return { width: width > 0 ? width : widget.width, height: height > 0 ? height : widget.height, aspect: 'none' };
  }
  return { width: widget.width, height: widget.height, aspect: widget.mode === 'stretch' ? 'none' : 'xMidYMid meet' };
}

export function layerReading(layer: Layer, metrics?: Metrics | null, monitoring = defaultMonitoring) {
  return layer.source && monitoringRule(monitoring, layer.source.split(':')[0]).mode !== 'off'
    ? widgetReading(layer.source, metrics) : undefined;
}

export function widgetFontSize(layer: Layer) {
  return layer.font ?? Math.min(layer.h * .78, 24);
}

export function widgetTextWidth(text: string, font: number) {
  // Use consistent advances for hug text across the editor and Android's different system fonts.
  const ems = [...text.normalize('NFC').trim().replace(/\s+/gu, ' ')].reduce((width, character) =>
    width + (/\p{Mark}/u.test(character) ? 0
      : /[ .,:;!'ijlI|]/u.test(character) ? .34
      : /[MW@%—ШЩЖЮФЫмшщжюфы]|\p{Script=Han}|\p{Script=Hangul}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Extended_Pictographic}/u.test(character) ? 1
      : .61), 0);
  return Math.ceil(ems * font);
}

export function layoutWidget(widget: Widget, width?: number, height?: number, metrics?: Metrics | null, monitoring?: Monitoring): Layer[] {
  const viewport = widgetViewport(widget, width, height);
  const children = new Map<string | undefined, Layer[]>();
  const originals = new Map<string, Layer>();
  const cache = new Map<string, Map<string, LayoutNode>>();
  for (const layer of widget.layers) {
    if (layer.hidden) continue;
    const siblings = children.get(layer.parent) ?? [];
    siblings.push(layer);
    children.set(layer.parent, siblings);
    originals.set(layer.id, layer);
  }

  function free(items: Layer[], w?: number, h?: number, left = 0, top = 0): LayoutNode[] {
    return items.map(layer => {
      const node = place(layer,
        layer.widthMode === 'fill' ? innerSize(w, layer.x) : undefined,
        layer.heightMode === 'fill' ? innerSize(h, layer.y) : undefined);
      return position(node, layer.x + left, layer.y + top);
    });
  }

  function place(layer: Layer, assignedW?: number, assignedH?: number): LayoutNode {
    const sizes = cache.get(layer.id) ?? new Map<string, LayoutNode>();
    const key = `${assignedW ?? ''}:${assignedH ?? ''}`;
    const cached = sizes.get(key);
    if (cached) return cached;
    const node = measure(layer, assignedW, assignedH);
    sizes.set(key, node);
    cache.set(layer.id, sizes);
    return node;
  }

  function measure(layer: Layer, assignedW?: number, assignedH?: number): LayoutNode {
    if (!isContainer(layer.kind)) {
      const text = layer.kind === 'text' || layer.kind === 'value';
      const font = widgetFontSize(layer);
      const width = text && layer.widthMode === 'hug'
        ? widgetTextWidth(presentation(layer, layerReading(layer, metrics, monitoring)).text, font) : layer.w;
      const height = text && layer.heightMode === 'hug' ? Math.ceil(font * 1.3) : layer.h;
      const w = constrain(layer, 'w', assignedW ?? width);
      const h = constrain(layer, 'h', assignedH ?? height);
      return { layer: { ...layer, w, h }, children: [] };
    }
    const left = layer.paddingLeft ?? 0;
    const top = layer.paddingTop ?? 0;
    const paddingW = left + (layer.paddingRight ?? 0);
    const paddingH = top + (layer.paddingBottom ?? 0);
    const items = children.get(layer.id) ?? [];
    const specifiedW = specifiedSize(layer, 'w', assignedW);
    const specifiedH = specifiedSize(layer, 'h', assignedH);
    const arrange = (w?: number, h?: number) => layer.kind === 'group'
      ? free(items, innerSize(w, paddingW), innerSize(h, paddingH), left, top)
      : flow(layer, items, innerSize(w, paddingW), innerSize(h, paddingH), left, top,
        innerSize(layer.maxW, paddingW), innerSize(layer.maxH, paddingH));
    const provisional = arrange(specifiedW, specifiedH);
    const naturalW = extent(provisional, 'w', left) + paddingW - left;
    const naturalH = extent(provisional, 'h', top) + paddingH - top;
    let w = specifiedW ?? constrain(layer, 'w', naturalW);
    let h = specifiedH ?? constrain(layer, 'h', naturalH);
    if (specifiedW === undefined && specifiedH === undefined) {
      // A limit on one hug dimension can reflow descendants and change the other dimension.
      if (w !== naturalW && h === naturalH) h = constrain(layer, 'h', extent(arrange(w), 'h', top) + paddingH - top);
      if (h !== naturalH && w === naturalW) w = constrain(layer, 'w', extent(arrange(undefined, h), 'w', left) + paddingW - left);
    }
    return { layer: { ...layer, w, h },
      children: specifiedW === w && specifiedH === h ? provisional : arrange(w, h) };
  }

  function flow(container: Layer, items: Layer[], w: number | undefined, h: number | undefined,
    left: number, top: number, maxW?: number, maxH?: number): LayoutNode[] {
    const row = container.kind === 'row';
    const main = row ? 'w' : 'h';
    const cross = row ? 'h' : 'w';
    const limit = row ? w : h;
    const crossSize = row ? h : w;
    const mainAlign = row ? container.alignX : container.alignY;
    const crossAlign = row ? container.alignY : container.alignX;
    const gap = container.gap ?? 0;
    const natural = items.map(layer => place(layer));
    const wrapAt = container.wrap ? limit ?? (row ? maxW : maxH) : undefined;
    function sizeLine(line: LayoutNode[], thickness?: number) {
      // Giving a nested container its cross size can wrap its contents and change
      // the space it consumes on the main axis. Measure it before sharing the rest.
      if (thickness !== undefined) line = line.map(node => {
        if (sizeMode(node.layer, cross) !== 'fill') return node;
        const layer = originals.get(node.layer.id)!;
        return place(layer, row ? undefined : thickness, row ? thickness : undefined);
      });
      if (limit === undefined) return line;
      const flexible = line.filter(node => sizeMode(node.layer, main) === 'fill').map(node => node.layer);
      const fixed = line.reduce((sum, { layer }) => sizeMode(layer, main) === 'fill' ? sum
        : sum + layer[main], gaps(gap, line.length));
      const widths = distribute(flexible.map(layer => sizeLimits(layer, main)), limit - fixed);
      const shares = new Map(flexible.map((layer, index) => [layer.id, widths[index]]));
      return line.map(node => {
        const share = shares.get(node.layer.id);
        const layer = originals.get(node.layer.id)!;
        const across = sizeMode(layer,cross) === 'fill' ? thickness : undefined;
        return share === undefined ? node : place(layer, row ? share : across, row ? across : share);
      });
    }
    let groups = wrapLines(natural, main, gap, wrapAt, limit !== undefined);
    let lines: LayoutNode[][];
    let thickness: number[];
    while (true) {
      lines = groups.map(line => sizeLine(line));
      thickness = crossSize === undefined
        ? lines.map(line => line.reduce((largest, { layer }) => Math.max(largest, layer[cross]), 0))
        : lines.length === 1 ? [crossSize]
        : distribute(lines.map(line => crossLimits(line, cross)), crossSize - gaps(gap, lines.length));
      if (crossSize === undefined) break;
      lines = lines.map((line, index) => line.some(node => sizeMode(node.layer, cross) === 'fill')
        ? sizeLine(line, thickness[index]) : line);
      if (wrapAt === undefined) break;
      // A nested wrap can increase a child's main size once its cross size is known.
      // Split overflowing lines only. Each retry adds a break, so it must terminate.
      const split = lines.flatMap(line => wrapLines(line, main, gap, wrapAt, limit !== undefined));
      if (split.length === groups.length) break;
      groups = split;
    }
    const crossSlack = crossSize === undefined ? 0
      : crossSize - thickness.reduce((sum, size) => sum + size, gaps(gap, lines.length));
    const lineSpacing = spacing(crossAlign, gap, crossSlack, lines.length);
    let crossStart = align(crossAlign, crossSlack);
    return lines.flatMap((nodes, index) => {
      const size = thickness[index];
      const occupied = nodes.reduce((sum, { layer }) => sum + layer[main], gaps(gap, nodes.length));
      const slack = limit === undefined ? 0 : limit - occupied;
      const itemSpacing = spacing(mainAlign, gap, slack, nodes.length);
      let start = align(mainAlign, slack);
      const positioned = nodes.map(node => {
        const offset = crossStart + align(crossAlign, size - node.layer[cross]);
        const result = position(node, left + (row ? start : offset), top + (row ? offset : start));
        start += node.layer[main] + itemSpacing;
        return result;
      });
      crossStart += size + lineSpacing;
      return positioned;
    });
  }

  const placed = new Map<string, Layer>();
  const remaining = free(children.get(undefined) ?? [], viewport.width, viewport.height);
  while (remaining.length) {
    const node = remaining.pop()!;
    placed.set(node.layer.id, node.layer);
    for (const child of node.children) remaining.push(child);
  }
  return widget.layers.flatMap(layer => placed.get(layer.id) ?? []);
}

type LayoutNode = { layer: Layer; children: LayoutNode[] };
type Axis = 'w' | 'h';
type SizeLimits = { min: number; max: number };

function sizeMode(layer: Layer, axis: Axis) {
  return axis === 'w' ? layer.widthMode : layer.heightMode;
}

function constrain(layer: Layer, axis: Axis, size: number) {
  const { min, max } = sizeLimits(layer, axis);
  return Math.max(min, Math.min(max, size));
}

function sizeLimits(layer: Layer, axis: Axis): SizeLimits {
  return { min: (axis === 'w' ? layer.minW : layer.minH) ?? 0,
    max: (axis === 'w' ? layer.maxW : layer.maxH) ?? Infinity };
}

function crossLimits(line: LayoutNode[], axis: Axis): SizeLimits {
  let min = 0;
  let max = 0;
  for (const { layer } of line) {
    const limits = sizeMode(layer, axis) === 'fill' ? sizeLimits(layer, axis) : { min: layer[axis], max: layer[axis] };
    min = Math.max(min, limits.min);
    max = Math.max(max, limits.max);
  }
  return { min, max };
}

function specifiedSize(layer: Layer, axis: Axis, assigned?: number) {
  const mode = sizeMode(layer, axis) ?? 'fixed';
  if (assigned !== undefined) return constrain(layer, axis, assigned);
  return mode === 'fixed' ? constrain(layer, axis, layer[axis]) : undefined;
}

function innerSize(size: number | undefined, padding: number) {
  return size === undefined ? undefined : Math.max(0, size - padding);
}

function extent(nodes: LayoutNode[], axis: Axis, start: number) {
  const coord = axis === 'w' ? 'x' : 'y';
  return nodes.reduce((end, { layer }) => Math.max(end, layer[coord] + layer[axis]), start);
}

function distribute(limits: SizeLimits[], available: number): number[] {
  const sizes: number[] = [];
  let flexible = limits.map((_, index) => index);
  let remaining = Math.max(0, available);
  while (flexible.length) {
    const share = remaining / flexible.length;
    const clamped = flexible.map(index => {
      const { min, max } = limits[index];
      return { index, size: Math.max(min, Math.min(max, share)) };
    });
    const consumed = clamped.reduce((sum, { size }) => sum + size, 0);
    // Freeze the bounds that prevent the current share, then divide the remainder again.
    const limited = clamped.filter(({ size }) => consumed > remaining && size > share
      || consumed < remaining && size < share);
    if (!limited.length) {
      for (const { index, size } of clamped) sizes[index] = size;
      break;
    }
    for (const { index, size } of limited) {
      sizes[index] = size;
      remaining -= size;
    }
    flexible = flexible.filter(index => sizes[index] === undefined);
  }
  return sizes;
}

function position(node: LayoutNode, x: number, y: number): LayoutNode {
  return { ...node, layer: { ...node.layer, x, y } };
}

function gaps(gap: number, count: number) {
  return gap * Math.max(0, count - 1);
}

function wrapLines(nodes: LayoutNode[], axis: Axis, gap: number, limit = Infinity, available = false) {
  const lines: LayoutNode[][] = [];
  let line: LayoutNode[] = [];
  let occupied = 0;
  for (const node of nodes) {
    const { layer } = node;
    const size = available && sizeMode(layer, axis) === 'fill' ? constrain(layer, axis, 0) : layer[axis];
    if (line.length && occupied + gap + size > limit) {
      lines.push(line);
      line = [];
      occupied = 0;
    }
    occupied += (line.length ? gap : 0) + size;
    line.push(node);
  }
  if (line.length) lines.push(line);
  return lines;
}

function spacing(alignment: Alignment | undefined, gap: number, slack: number, count: number) {
  return gap + (alignment === 'between' && count > 1 ? Math.max(0, slack) / (count - 1) : 0);
}

function align(alignment: Alignment | undefined, slack: number) {
  return Math.max(0, slack) * (alignment === 'end' ? 1 : alignment === 'center' ? .5 : 0);
}

export function worldLayers(layers: Layer[]): (Layer & { rotation: number })[] {
  const local = new Map(layers.map(layer => [layer.id, layer]));
  type WorldLayer = Layer & { rotation: number };
  const placed = new Map<string, WorldLayer>();

  function toWorld(layer: Layer): WorldLayer {
    const known = placed.get(layer.id);
    if (known) return known;
    const parent = layer.parent ? local.get(layer.parent) : undefined;
    const result = { ...layer, rotation: layer.rotation ?? 0 };
    if (parent) {
      const world = toWorld(parent);
      const angle = world.rotation * Math.PI / 180;
      const dx = layer.x + (layer.w - world.w) / 2;
      const dy = layer.y + (layer.h - world.h) / 2;
      result.x = world.x + (world.w - layer.w) / 2 + dx * Math.cos(angle) - dy * Math.sin(angle);
      result.y = world.y + (world.h - layer.h) / 2 + dx * Math.sin(angle) + dy * Math.cos(angle);
      result.rotation += world.rotation;
    }
    placed.set(layer.id, result);
    return result;
  }

  return layers.map(toWorld);
}
