export type Metric = string;
export const watchedProcessMetric = 'process.watch';

export type Card = {
  id: string;
  label: string;
  metric: Metric;
  color: string;
  bar: boolean;
  process?: string;
};

export type Layout = { version: number; cards: Card[] };
export type MetricDescriptor = { id: Metric; label: string; group: string; color: string; bar: boolean };
export type MetricReading = {
  value: number | string | null;
  unit: string;
  detail?: string;
  percent?: number;
  rows?: { label: string; value: string }[];
};
export type Metrics = {
  cpu: number;
  ram: number;
  usedMiB: number;
  totalMiB: number;
  values?: Record<string, MetricReading>;
};
export type Pending = { code: string; name: string };
export type AgentState = {
  layout: Layout;
  metrics: Metrics | null;
  adb: string;
  paired: boolean;
  connected: boolean;
  pending: Pending | null;
  catalog?: MetricDescriptor[];
  panelProtocol?: number | null;
};

export type PanelUpdate =
  | { type: 'layout'; layout: Layout }
  | { type: 'metrics'; metrics: Metrics }
  | { type: 'offline' };

export const cardLimit = 12;

export const legacyCatalog: MetricDescriptor[] = [
  { id: 'cpu', label: 'Процессор', group: 'CPU', color: '#70e3ba', bar: true },
  { id: 'ram', label: 'Оперативная память', group: 'RAM', color: '#a9a3fa', bar: true },
];

export const colors = ['#70e3ba', '#78cffe', '#a9a3fa', '#f0a4cd', '#ffb888', '#e6d187'];
const numberFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });

export function formatMetricNumber(value: number): string {
  return numberFormat.format(value);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[\da-f]{6}$/i.test(value);
}

function isMetric(value: unknown): value is Metric {
  return typeof value === 'string' && /^[a-z][a-z0-9_.]{0,47}$/.test(value);
}

export function isProcessName(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value === value.trim() && [...value].length <= 80
    && !/[\p{Cc}<>:"/\\|?*]/u.test(value);
}

export function isLayout(value: unknown): value is Layout {
  if (!isObject(value) || !Number.isSafeInteger(value.version) || Number(value.version) < 0) return false;
  const cards = value.cards;
  if (!Array.isArray(cards) || cards.length < 1 || cards.length > cardLimit) return false;
  const ids = new Set<string>();
  for (const card of cards) {
    if (!isObject(card) || typeof card.id !== 'string' || !/^[a-z0-9-]{1,47}$/i.test(card.id) || ids.has(card.id)) return false;
    if (typeof card.label !== 'string' || !card.label.trim() || [...card.label].length > 32) return false;
    if (!isMetric(card.metric) || !isColor(card.color) || typeof card.bar !== 'boolean') return false;
    if (card.metric === watchedProcessMetric ? !isProcessName(card.process) : card.process !== undefined) return false;
    ids.add(card.id);
  }
  return true;
}

function inRange(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max;
}

function isReading(value: unknown): value is MetricReading {
  return isObject(value)
    && (value.value === null || typeof value.value === 'string' || Number.isFinite(value.value))
    && typeof value.unit === 'string'
    && (value.detail === undefined || typeof value.detail === 'string')
    && (value.percent === undefined || Number.isFinite(value.percent))
    && (value.rows === undefined || (Array.isArray(value.rows) && value.rows.every(row =>
      isObject(row) && typeof row.label === 'string' && typeof row.value === 'string')));
}

export function isMetrics(value: unknown): value is Metrics {
  return isObject(value) && inRange(value.cpu, 100) && inRange(value.ram, 100)
    && inRange(value.totalMiB, Number.MAX_SAFE_INTEGER) && inRange(value.usedMiB, value.totalMiB)
    && (value.values === undefined || (isObject(value.values) && Object.values(value.values).every(isReading)));
}

function isCatalog(value: unknown): value is MetricDescriptor[] {
  if (!Array.isArray(value)) return false;
  const ids = new Set<string>();
  for (const item of value) {
    if (!isObject(item) || !isMetric(item.id) || ids.has(item.id) || typeof item.label !== 'string'
      || !item.label.trim() || typeof item.group !== 'string' || !item.group.trim()
      || !isColor(item.color) || typeof item.bar !== 'boolean') return false;
    ids.add(item.id);
  }
  return true;
}

export function isAgentState(value: unknown): value is AgentState {
  return isObject(value) && isLayout(value.layout) && (value.metrics === null || isMetrics(value.metrics))
    && typeof value.adb === 'string' && typeof value.paired === 'boolean' && typeof value.connected === 'boolean'
    && (value.catalog === undefined || isCatalog(value.catalog))
    && (value.panelProtocol == null || (Number.isSafeInteger(value.panelProtocol) && Number(value.panelProtocol) > 0))
    && (value.pending === null || (isObject(value.pending)
      && typeof value.pending.name === 'string' && typeof value.pending.code === 'string'));
}

export function readingFor(card: Card, metrics: Metrics | null): MetricReading | undefined {
  if (!metrics) return;
  const key = metricKey(card);
  if (metrics.values && Object.hasOwn(metrics.values, key)) return metrics.values[key];
  if (card.metric === 'cpu') return { value: metrics.cpu, unit: '%', percent: metrics.cpu };
  if (card.metric === 'ram') return {
    value: metrics.ram, unit: '%', percent: metrics.ram,
    detail: `${formatMetricNumber(metrics.usedMiB / 1024)} из ${formatMetricNumber(metrics.totalMiB / 1024)} ГиБ`,
  };
}

export function metricKey(card: Card): string {
  return card.metric === watchedProcessMetric ? `${card.metric}:${card.process ?? ''}` : card.metric;
}

export function descriptorLabel(descriptor: MetricDescriptor): string {
  return [...descriptor.label].slice(0, 32).join('');
}

export function parsePanelUpdate(data: unknown): PanelUpdate | null {
  if (typeof data !== 'string') return null;
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return null;
  }
  if (!isObject(value)) return null;
  if (value.type === 'offline') return { type: 'offline' };
  if (value.type === 'layout' && isLayout(value.layout)) return { type: 'layout', layout: value.layout };
  if (value.type === 'metrics' && isMetrics(value.metrics)) return { type: 'metrics', metrics: value.metrics };
  return null;
}

export type Draft = { saved: Layout; cards: Card[] };

export function isDirty(draft: Draft): boolean {
  return draft.saved.cards.length !== draft.cards.length || draft.cards.some((card, index) => {
    const saved = draft.saved.cards[index];
    return card.id !== saved.id || card.label !== saved.label || card.metric !== saved.metric
      || card.color !== saved.color || card.bar !== saved.bar || card.process !== saved.process;
  });
}

export function receiveLayout(draft: Draft | null, saved: Layout): Draft {
  if (!draft) return { saved, cards: saved.cards };
  if (saved.version <= draft.saved.version) return draft;
  return { saved, cards: isDirty(draft) ? draft.cards : saved.cards };
}

export function confirmPublication(draft: Draft, sent: Layout): Draft {
  const published = { ...sent, version: sent.version + 1 };
  if (draft.saved.version > published.version) return draft;
  return { saved: published, cards: draft.cards };
}

export function moveCard(cards: Card[], from: number, to: number): Card[] {
  if (from === to || from < 0 || from >= cards.length || to < 0 || to >= cards.length) return cards;
  const next = cards.slice();
  const [card] = next.splice(from, 1);
  next.splice(to, 0, card);
  return next;
}
