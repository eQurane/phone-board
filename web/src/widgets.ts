import { editCards, isColor, isId, isProcessName, type Card, type Draft, type Rect, type MetricReading, type Metrics, type SeriesPoint } from './model.ts';

export const kinds = {
  text: 'Подпись', value: 'Значение', bar: 'Полоса', vertical: 'Вертикальная полоса',
  ring: 'Кольцо', arc: 'Дуга', scale: 'Шкала', chart: 'График истории',
  background: 'Фон', line: 'Линия', circle: 'Круг', rect: 'Прямоугольник',
};
export type Kind = keyof typeof kinds;
export type Parameter = 'text' | 'color' | 'unit' | 'source' | 'precision';
export type Overrides = Record<string, string | number>;
export type Layer = Rect & {
  id: string; kind: Kind; color: string; text?: string; open: Parameter[];
  source?: string; font?: number; precision?: number; unit?: string; prefix?: string; fallback?: string;
  max?: number; thresholds?: { at: number; color: string }[];
};
export type Widget = { id: string; name: string; width: number; height: number; folder?: string; layers: Layer[] };
export type Library = { revision: number; widgets: Widget[]; favorites: string[] };

export function widgetCard(widget: Widget): Card {
  return { id: crypto.randomUUID(), label: widget.name, metric: 'widget', color: '#87e9c7', bar: false, widget };
}

export function parameterKey(layer: Layer, field: Parameter) {
  return layer.id + ':' + field;
}

export function resolveLayer(layer: Layer, overrides?: Overrides): Layer {
  if (!overrides) return layer;
  const result = { ...layer };
  for (const field of layer.open) {
    const key = parameterKey(layer, field);
    if (Object.hasOwn(overrides, key)) Object.assign(result, { [field]: overrides[key] });
  }
  return result;
}

export function planChange(initial: Draft, id: string, widget?: Widget) {
  const exposed = new Set(widget?.layers.flatMap(layer => layer.open.map(key => parameterKey(layer, key))));
  const uses: string[] = [];
  const removed: { place: string; layer: number; field: Parameter }[] = [];
  let draft = initial;
  for (const view of ['portrait', 'landscape'] as const) {
    for (const page of initial.dashboards[view].pages) {
      draft = editCards(draft, view, cards => cards.flatMap((card, index) => {
        if (card.widget?.id !== id) return card;
        const place = [view === 'portrait' ? 'Вертикально' : 'Горизонтально', page.name, (index + 1) + '. ' + card.label].join(' · ');
        uses.push(place);
        if (!widget) return [];
        const overrides = { ...card.overrides };
        card.widget.layers.forEach((layer, i) => {
          for (const field of layer.open) {
            const key = parameterKey(layer, field);
            if (Object.hasOwn(overrides, key) && !exposed.has(key)) {
              removed.push({ place, layer: i + 1, field });
              delete overrides[key];
            }
          }
        });
        return { ...card, label: widget.name, widget, overrides: Object.keys(overrides).length ? overrides : undefined };
      }), page.id);
    }
  }
  return { draft, uses, removed };
}

export function parameters(kind: Kind): Parameter[] {
  if (kind === 'text') return ['text', 'color'];
  if (kind === 'value') return ['source', 'color', 'unit', 'precision'];
  if (['bar', 'vertical', 'ring', 'arc', 'scale', 'chart'].includes(kind)) return ['source', 'color'];
  return ['color'];
}

export function watchSource(exe = 'phoneboard.exe', part = 'cpu') {
  return 'process.watch:' + exe + (part === 'ram' ? ':ram' : '');
}

export function rankSource(id: string, rank: string | number = 1, part = 'value') {
  return [id, rank, part].join(':');
}

export function isRanking(id: string) {
  return id === 'processes.cpu' || id === 'processes.ram';
}

export function sourceParts(source = '') {
  const [id, argument, part] = source.split(':');
  const ranked = isRanking(id);
  return { id, argument, part, ranked, text: id === 'pc.clock' || (ranked && part === 'name') };
}

function validField(field: Parameter, value: unknown, kind: Kind) {
  if (field === 'color') return isColor(value);
  if (field === 'precision') return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 6;
  if (typeof value !== 'string') return false;
  if (field !== 'source') return true;
  const { id, argument, part, ranked, text } = sourceParts(value);
  if (text && kind !== 'value') return false;
  if (id === 'pc.clock') return /^pc\.clock:(date|time|dm|hm)$/.test(value);
  if (id === 'process.watch') return isProcessName(argument) && value === watchSource(argument, part);
  if (ranked && argument !== undefined) {
    return /^[1-5]$/.test(argument) && (part === 'name' || part === 'value') && value === rankSource(id, argument, part);
  }
  return /^[a-z][a-z0-9_.]{0,47}$/.test(value);
}

export function validWidget(value: unknown, overrides?: unknown): value is Widget {
  const widget = value as Widget;
  const size = (n: number) => Number.isInteger(n) && n > 0 && n <= 8192;
  const name = (s: string) => typeof s === 'string' && !!s.trim() && [...s].length <= 32 && !/\p{Cc}/u.test(s);
  if (!widget || !isId(widget.id) || !name(widget.name) || (widget.folder !== undefined && !name(widget.folder))
    || !size(widget.width) || !size(widget.height) || !Array.isArray(widget.layers)) return false;
  const ids = new Set<string>();
  const exposed = new Map<string, { field: Parameter; kind: Kind }>();
  for (const layer of widget.layers) {
    if (!layer || !isId(layer.id) || ids.has(layer.id) || !Object.hasOwn(kinds,layer.kind)
      || !Number.isInteger(layer.x) || !Number.isInteger(layer.y) || !size(layer.w) || !size(layer.h)
      || !Array.isArray(layer.open) || !isColor(layer.color) || new Set(layer.open).size !== layer.open.length
      || (layer.font !== undefined && !size(layer.font))
      || (layer.max !== undefined && (!Number.isFinite(layer.max) || layer.max <= 0))
      || [layer.text, layer.prefix, layer.unit, layer.fallback].some(s => s !== undefined && typeof s !== 'string')) return false;
    ids.add(layer.id);
    const fields = parameters(layer.kind);
    if (fields.includes('source') ? !validField('source', layer.source, layer.kind) : layer.source !== undefined) return false;
    if (layer.precision !== undefined && !validField('precision', layer.precision, layer.kind)) return false;
    if (layer.thresholds !== undefined && (!Array.isArray(layer.thresholds)
      || !layer.thresholds.every(t => t && Number.isFinite(t.at) && isColor(t.color)))) return false;
    for (const field of layer.open) {
      if (!fields.includes(field)) return false;
      exposed.set(parameterKey(layer, field), { field, kind: layer.kind });
    }
  }
  return overrides === undefined || (!!overrides && typeof overrides === 'object' && !Array.isArray(overrides)
    && Object.entries(overrides).every(([key, value]) => {
      const parameter = exposed.get(key);
      return parameter && validField(parameter.field, value, parameter.kind);
    }));
}

export function widgetReading(source: string, metrics?: Metrics | null) {
  const values = metrics?.values;
  if (!values) return;
  if (Object.hasOwn(values, source)) return values[source];
  // The editor also gets unpublished process fields under their shared sampling name.
  if (source.startsWith('process.watch:')) return values[source.toLowerCase()];
}

export function presentation(layer: Layer, reading?: MetricReading) {
  const value = reading?.value;
  const missing = value == null;
  let color = layer.color;
  let threshold = -Infinity;
  for (const rule of layer.thresholds ?? []) {
    if (typeof value === 'number' && value >= rule.at && rule.at >= threshold) {
      color = rule.color;
      threshold = rule.at;
    }
  }
  const number = typeof value === 'number' ? value.toFixed(layer.precision ?? 1).replace('.', ',') : value;
  const unit = sourceParts(layer.source).text ? '' : layer.unit ?? reading?.unit;
  const text = layer.kind === 'text' ? layer.text ?? '' : missing ? layer.fallback ?? '—'
    : (layer.prefix ?? '') + number + (unit ? ' ' + unit : '');
  const fraction = typeof value !== 'number' ? undefined :
    Math.min(1, Math.max(0, layer.max ? value / layer.max : (reading?.percent ?? value) / 100));
  return { color, text, fraction };
}

// The agent normalizes time to 0..1000 for the common monitoring window.
export function historyPath(points: SeriesPoint[], unit: string) {
  const data = points.flatMap(([, value]) => value == null ? [] : [value]);
  if (!data.length) return '';
  const low = unit === '%' ? 0 : Math.min(...data);
  const high = unit === '%' ? 100 : Math.max(...data);
  let path = '';
  let move = true;
  for (const [time, value] of points) {
    if (value === null) { move = true; continue; }
    const y = high === low ? 50 : 98 - 96 * (value - low) / (high - low);
    path += (move ? 'M' : 'L') + time + ' ' + y + (move ? 'l0 0' : '');
    move = false;
  }
  return path;
}

export function newWidget(name = 'Новый виджет'): Widget {
  return { id: crypto.randomUUID(), name, width: 360, height: 200, layers: [] };
}

export function duplicateWidget(widget: Widget): Widget {
  return { ...structuredClone(widget), id: crypto.randomUUID(), name: ('Копия · ' + widget.name).slice(0, 32) };
}

export function fromReady(option: import('./model.ts').MetricDescriptor): Widget {
  const widget = newWidget(option.label);
  const source = option.id;
  const base = { color: option.color, x: 20, w: 320 };
  widget.layers.push({ ...base, id: 'title', kind: 'text', text: option.label, font: 20,
    y: 20, h: 36, open: ['text', 'color'] });
  if (option.id === 'process.watch') {
    widget.layers.push(
      { ...base, id: 'cpu', kind: 'value', source: watchSource(), font: 28, y: 62, h: 56, open: parameters('value') },
      { ...base, id: 'ram', kind: 'value', source: watchSource('phoneboard.exe', 'ram'), font: 28, y: 120, h: 56, open: parameters('value') },
    );
  } else if (isRanking(source)) {
    widget.width = 480;
    widget.height = 240;
    for (let rank = 1; rank <= 5; rank++) {
      const row = { ...base, kind: 'value' as const, y: 56 + (rank - 1) * 34, h: 32, font: 17 };
      widget.layers.push(
        { ...row, id: 'name' + rank, source: rankSource(source, rank, 'name'), w: 292, open: ['source', 'color'] },
        { ...row, id: 'value' + rank, source: rankSource(source, rank), x: 320, w: 148, open: parameters('value') },
      );
    }
  } else if (option.intervals) {
    widget.layers.push({ ...base, id: 'reading', kind: 'value', source, font: 38,
      y: 64, h: 70, open: parameters('value') });
    if (option.bar) widget.layers.push({ ...base, id: 'meter', kind: 'bar', source,
      y: 155, h: 12, open: parameters('bar') });
  }
  return widget;
}
