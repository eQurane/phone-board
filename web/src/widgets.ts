import { editCards, isColor, isId, isProcessName, type Card, type Draft, type DraftHistory, type Rect, type MetricReading, type Metrics, type SeriesPoint } from './model.ts';

import { adaptWidgetLinks } from './navigation-cards.ts';

export const kinds = {
  button: 'Кнопка', cover: 'Обложка', track: 'Название трека', artist: 'Исполнитель', playback: 'Воспроизведение',
  volume: 'Громкость', sound: 'Состояние звука',
  text: 'Подпись', value: 'Значение', bar: 'Полоса', vertical: 'Вертикальная полоса',
  ring: 'Кольцо', arc: 'Дуга', scale: 'Шкала', chart: 'График истории',
  background: 'Фон', image: 'Изображение', icon: 'Иконка', line: 'Линия', circle: 'Круг', rect: 'Прямоугольник',
  group: 'Группа', row: 'Горизонтальный контейнер', column: 'Вертикальный контейнер',
};
export type Kind = keyof typeof kinds;
export const actions = {
  page: 'К странице', next: 'Следующая страница', previous: 'Предыдущая страница', togglePin: 'Закрепить',
  lockComputer: 'Заблокировать компьютер',
  play: 'Слушать', pause: 'Пауза', playPause: 'Пуск / пауза', previousTrack: 'Предыдущий трек', nextTrack: 'Следующий трек',
  volumeUp: 'Громче', volumeDown: 'Тише', mute: 'Отключить звук', unmute: 'Включить звук',
  discordMute: 'Discord · Микрофон', discordDeaf: 'Discord · Звук', disconnect: 'Discord · Выйти из канала',
};
export function audioLayer(layer: Layer) {
  return layer.kind === 'volume' || layer.kind === 'sound'
    || ['volumeUp','volumeDown','mute','unmute'].includes(layer.action ?? '');
}
export function audioApp(name: unknown): name is string {
  return isProcessName(name) && /.+\.exe$/i.test(name);
}
export type Action = keyof typeof actions;
export function playerLayer(layer:Layer) {
  return ['track','artist','cover','playback'].includes(layer.kind)
    || ['play','pause','playPause','nextTrack','previousTrack'].includes(layer.action ?? '');
}
export function isContainer(kind: Kind) {
  return kind === 'group' || kind === 'row' || kind === 'column';
}
export type SizeMode = 'fixed' | 'hug' | 'fill';
export type Alignment = 'start' | 'center' | 'end' | 'between';
export type Parameter = 'text' | 'color' | 'unit' | 'source' | 'precision';
export type Overrides = Record<string, string | number>;
export type Layer = Rect & {
  action?: Action; targetPageId?: string; app?: string; step?: number;
  id: string; kind: Kind; color: string; text?: string; open: Parameter[]; resource?: string;
  source?: string; font?: number; precision?: number; unit?: string; prefix?: string; fallback?: string;
  max?: number; thresholds?: { at: number; color: string }[];
  parent?: string; name?: string; hidden?: boolean; locked?: boolean;
  rotation?: number; opacity?: number; background?: string; radius?: number; clip?: boolean;
  widthMode?: SizeMode; heightMode?: SizeMode; minW?: number; maxW?: number; minH?: number; maxH?: number;
  paddingTop?: number; paddingRight?: number; paddingBottom?: number; paddingLeft?: number;
  gap?: number; alignX?: Alignment; alignY?: Alignment; wrap?: boolean;
};
export type Widget = { id: string; name: string; width: number; height: number; folder?: string; layers: Layer[];
  mode?: 'fit' | 'stretch' | 'responsive' };
export type Resource = { id: string; name: string };
export type Library = { revision: number; widgets: Widget[]; favorites: string[]; resources?: Resource[] };
export function isFont(id: string) {
  return /^[0-9a-f]{64}\.(ttf|otf)$/.test(id);
}

export function isImage(kind: Kind) {
  return kind === 'image' || kind === 'icon';
}

// Keep page undo/redo in sync without modifying the saved publications.
function mapDraftHistory(history: DraftHistory, update: (draft: Draft) => Draft): DraftHistory {
  const revised = new Map<Draft, Draft>();
  function sync(draft: Draft) {
    const known = revised.get(draft);
    if (known) return known;
    const updated = update(draft);
    revised.set(draft,updated);
    return updated;
  }
  const edit = (entry: DraftHistory['past'][number]) =>
    ({ ...entry, before:sync(entry.before), after:sync(entry.after) });
  return { ...history, draft:history.draft && sync(history.draft), past:history.past.map(edit), future:history.future.map(edit) };
}

export function layerName(layer: Layer) {
  return layer.name ?? (layer.text?.trim() || (layer.action ? actions[layer.action] : kinds[layer.kind]));
}

export function resourceUses(history: DraftHistory, id: string) {
  const places = new Map<string,string>();
  const seen = new Set<Draft>();
  function visit(draft: Draft) {
    if (seen.has(draft)) return;
    seen.add(draft);
    const prefix = draft === history.draft ? '' : 'История черновика · ';
    for (const view of ['portrait','landscape'] as const) {
      const orientation = view === 'portrait' ? 'Вертикально' : 'Горизонтально';
      draft.dashboards[view].pages.forEach((page,p) => page.cards.forEach((card,i) => {
        card.widget?.layers.forEach((layer,j) => {
          const key = card.id + ':' + layer.id;
          if (layer.resource !== id || places.has(key)) return;
          places.set(key, prefix + [orientation, (p + 1) + '. ' + page.name, (i + 1) + '. ' + card.label,
            'слой ' + (j + 1) + ' · ' + layerName(layer)].join(' · '));
        });
      }));
    }
  }
  if (history.draft) visit(history.draft);
  for (const entry of [...history.past,...history.future]) {
    visit(entry.before);
    visit(entry.after);
  }
  return [...places.values()];
}

export function replaceResource(history: DraftHistory, id: string, replacement: string): DraftHistory {
  return mapDraftHistory(history, draft => {
    let updated = draft;
    for (const view of ['portrait','landscape'] as const) {
      for (const page of draft.dashboards[view].pages) {
        updated = editCards(updated, view, cards => cards.map(card => {
          const widget = card.widget;
          if (!widget?.layers.some(l => l.resource === id)) return card;
          const layers = widget.layers.map(l => l.resource === id ? {...l,resource:replacement} : l);
          return {...card, widget:{...widget,layers}};
        }), page.id);
      }
    }
    return updated;
  });
}

// A lock protects its descendants, and also the containers that could transform
// or remove it. Siblings remain editable.
export function layerIndex(layers: Layer[]) {
  const byId = new Map(layers.map(layer => [layer.id,layer]));
  const children = new Map<string | undefined,Layer[]>();
  const protectedIds = new Set<string>();
  function ancestors(layer: Layer) {
    const parents: Layer[] = [];
    for (let parent = layer.parent; parent;) {
      const current = byId.get(parent);
      if (!current || parents.includes(current)) break;
      parents.push(current);
      parent = current.parent;
    }
    return parents;
  }
  for (const layer of layers) {
    const siblings = children.get(layer.parent) ?? [];
    siblings.push(layer);
    children.set(layer.parent,siblings);
    if (layer.locked) {
      protectedIds.add(layer.id);
      for (const parent of ancestors(layer)) protectedIds.add(parent.id);
    }
  }
  function editable(id: string) {
    const layer = byId.get(id);
    return !!layer && !protectedIds.has(id) && !ancestors(layer).some(parent=>parent.locked);
  }
  return { byId, children, ancestors, editable };
}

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
  const removed: { id: string; place: string; layer: number; field: Parameter }[] = [];
  let draft = initial;
  for (const view of ['portrait', 'landscape'] as const) {
    const pages = initial.dashboards[view].pages;
    for (const [pageIndex, page] of pages.entries()) {
      const pageName = pages.some(other => other !== page && other.name === page.name)
        ? page.name + ' (стр. ' + (pageIndex + 1) + ')' : page.name;
      draft = editCards(draft, view, cards => cards.flatMap((card, index) => {
        if (card.widget?.id !== id) return card;
        const place = [view === 'portrait' ? 'Вертикально' : 'Горизонтально', pageName, (index + 1) + '. ' + card.label].join(' · ');
        uses.push(place);
        if (!widget) return [];
        const overrides = { ...card.overrides };
        card.widget.layers.forEach((layer, i) => {
          for (const field of layer.open) {
            const key = parameterKey(layer, field);
            if (Object.hasOwn(overrides, key) && !exposed.has(key)) {
              removed.push({ id: card.id + ':' + key, place, layer: i + 1, field });
              delete overrides[key];
            }
          }
        });
        return { ...card, label: widget.name, widget:adaptWidgetLinks(widget,pages), overrides: Object.keys(overrides).length ? overrides : undefined };
      }), page.id);
    }
  }
  return { draft, uses, removed };
}

// A page undo can restore an entire page. Keep linked cards current on both sides
// of the edit, without adding a page action or modifying its saved publication.
export function planWidgetSave(history: DraftHistory, widget: Widget) {
  const removed: ReturnType<typeof planChange>['removed'] = [];
  const seen = new Set<string>();
  const sync = (draft: Draft) => {
    const plan = planChange(draft,widget.id,widget);
    for (const loss of plan.removed) {
      if (seen.has(loss.id)) continue;
      seen.add(loss.id);
      removed.push(draft === history.draft ? loss : {...loss, place:'История черновика · ' + loss.place});
    }
    return plan.draft;
  };
  return { removed, history:mapDraftHistory(history,sync) };
}

export function parameters(kind: Kind): Parameter[] {
  if (isContainer(kind) || isImage(kind)) return [];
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

export function validWidget(value: unknown, overrides?: unknown, pages?:ReadonlySet<string>): value is Widget {
  const widget = value as Widget;
  const size = (n: number) => Number.isInteger(n) && n > 0 && n <= 8192;
  const name = (s: string) => typeof s === 'string' && !!s.trim() && [...s].length <= 32 && !/\p{Cc}/u.test(s);
  if (!widget || !isId(widget.id) || !name(widget.name) || (widget.folder !== undefined && !name(widget.folder))
    || (widget.mode !== undefined && !['fit','stretch','responsive'].includes(widget.mode))
    || !size(widget.width) || !size(widget.height) || !Array.isArray(widget.layers)) return false;
  const ids = new Map<string, Layer>();
  const exposed = new Map<string, { field: Parameter; kind: Kind }>();
  for (const layer of widget.layers) {
    if (!layer || !isId(layer.id) || ids.has(layer.id) || !Object.hasOwn(kinds,layer.kind)
      || !Number.isInteger(layer.x) || !Number.isInteger(layer.y) || !size(layer.w) || !size(layer.h)
      || !Array.isArray(layer.open) || !isColor(layer.color) || new Set(layer.open).size !== layer.open.length
      || (layer.font !== undefined && !size(layer.font))
      || (layer.max !== undefined && (!Number.isFinite(layer.max) || layer.max <= 0))
      || [layer.text, layer.prefix, layer.unit, layer.fallback].some(s => s !== undefined && typeof s !== 'string')) return false;
    if ((layer.name !== undefined && !name(layer.name))
      || (layer.background !== undefined && !isColor(layer.background))
      || (layer.rotation !== undefined && !Number.isFinite(layer.rotation))
      || (layer.opacity !== undefined && !(Number.isFinite(layer.opacity) && layer.opacity >= 0 && layer.opacity <= 1))
      || [layer.hidden,layer.locked,layer.clip,layer.wrap].some(v => v !== undefined && typeof v !== 'boolean')
      || [layer.widthMode,layer.heightMode].some(v => v !== undefined && !['fixed','hug','fill'].includes(v))
      || [layer.alignX,layer.alignY].some(v => v !== undefined && !['start','center','end','between'].includes(v))
      || [layer.radius,layer.gap,layer.paddingTop,layer.paddingRight,layer.paddingBottom,layer.paddingLeft]
        .some(n => n !== undefined && n !== 0 && !size(n))
      || [layer.minW,layer.maxW,layer.minH,layer.maxH].some(n => n !== undefined && !size(n))
      || (layer.minW ?? 1) > (layer.maxW ?? 8192) || (layer.minH ?? 1) > (layer.maxH ?? 8192)) return false;
    if (isImage(layer.kind)) {
      if (typeof layer.resource !== 'string' || !/^[0-9a-f]{64}\.(png|jpg|svg|webp)$/.test(layer.resource)) return false;
    } else if (layer.resource !== undefined &&
      (typeof layer.resource !== 'string' || !isFont(layer.resource) || !['text','value'].includes(layer.kind))) return false;
    ids.set(layer.id,layer);
    if (layer.kind === 'button' ? !layer.action || !Object.hasOwn(actions,layer.action) : layer.action !== undefined) return false;
    if (layer.action === 'page' ? !isId(layer.targetPageId) : layer.targetPageId !== undefined) return false;
    if (layer.targetPageId && pages && !pages.has(layer.targetPageId)) return false;
    if (layer.app !== undefined && (!audioLayer(layer) || !audioApp(layer.app))) return false;
    if (layer.step !== undefined && (!(layer.action === 'volumeUp' || layer.action === 'volumeDown')
      || !Number.isInteger(layer.step) || layer.step < 1 || layer.step > 100)) return false;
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
  // Parents may follow children in the saved stacking order. Reject cycles before recursive rendering.
  for (const layer of widget.layers) {
    let node = layer;
    for (let depth = 0; node.parent !== undefined; depth++) {
      const parent = ids.get(node.parent);
      if (!parent || !isContainer(parent.kind) || depth >= 64) return false;
      node = parent;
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
  const button = (action: Action, x: number, w: number): Layer => ({
    ...base, id:action, kind:'button', action, x, y:136, w, h:48, font:17, radius:12, background:'#263342', open:['color'],
  });
  if (source === 'navigation.button') {
    return { ...widget, height:96, layers:[{...button('next',0,360), y:0, h:96, font:24}] };
  }
  if (source === 'media.player') {
    widget.layers.push(
      { ...base, id:'base', kind:'background', x:0, y:0, w:360, h:200, color:'#141e28', radius:18, open:[] },
      { ...base, id:'cover', kind:'cover', w:96, y:20, h:96, radius:10, open:[] },
      { ...base, id:'track', kind:'track', x:132, w:208, y:20, h:36, font:21, color:'#ffffff', open:['color'] },
      { ...base, id:'artist', kind:'artist', x:132, w:208, y:56, h:30, font:16, color:'#c8d2df', open:['color'] },
      { ...base, id:'status', kind:'playback', x:132, w:208, y:86, h:30, font:14, open:['color'] },
      { ...button('previousTrack',20,84), text:'Назад' }, button('playPause',112,136),
      { ...button('nextTrack',256,84), text:'Далее' },
    );
    return widget;
  }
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
