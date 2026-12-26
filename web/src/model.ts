export type Metric = 'cpu' | 'ram';

export type Card = {
  id: string;
  label: string;
  metric: Metric;
  color: string;
  bar: boolean;
};

export type Layout = { version: number; cards: Card[] };
export type Metrics = { cpu: number; ram: number; usedMiB: number; totalMiB: number };
export type Pending = { code: string; name: string };
export type AgentState = {
  layout: Layout;
  metrics: Metrics | null;
  adb: string;
  paired: boolean;
  connected: boolean;
  pending: Pending | null;
};

export type PanelUpdate =
  | { type: 'layout'; layout: Layout }
  | { type: 'metrics'; metrics: Metrics }
  | { type: 'offline' };

export const cardLimit = 12;

export const metricOptions = {
  cpu: { label: 'Процессор', short: 'CPU', color: '#70e3ba' },
  ram: { label: 'Оперативная память', short: 'RAM', color: '#a9a3fa' },
} satisfies Record<Metric, { label: string; short: string; color: string }>;

export const colors = ['#70e3ba', '#78cffe', '#a9a3fa', '#f0a4cd', '#ffb888', '#e6d187'];

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function isColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[\da-f]{6}$/i.test(value);
}

export function isLayout(value: unknown): value is Layout {
  if (!isObject(value) || !Number.isSafeInteger(value.version) || Number(value.version) < 0) return false;
  const cards = value.cards;
  if (!Array.isArray(cards) || cards.length < 1 || cards.length > cardLimit) return false;
  const ids = new Set<string>();
  for (const card of cards) {
    if (!isObject(card) || typeof card.id !== 'string' || !/^[a-z0-9-]{1,47}$/i.test(card.id) || ids.has(card.id)) return false;
    if (typeof card.label !== 'string' || !card.label.trim() || [...card.label].length > 32) return false;
    if ((card.metric !== 'cpu' && card.metric !== 'ram') || !isColor(card.color) || typeof card.bar !== 'boolean') return false;
    ids.add(card.id);
  }
  return true;
}

function inRange(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max;
}

export function isMetrics(value: unknown): value is Metrics {
  return isObject(value) && inRange(value.cpu, 100) && inRange(value.ram, 100)
    && inRange(value.totalMiB, Number.MAX_SAFE_INTEGER) && inRange(value.usedMiB, value.totalMiB);
}

export function isAgentState(value: unknown): value is AgentState {
  return isObject(value) && isLayout(value.layout) && (value.metrics === null || isMetrics(value.metrics))
    && typeof value.adb === 'string' && typeof value.paired === 'boolean' && typeof value.connected === 'boolean'
    && (value.pending === null || (isObject(value.pending)
      && typeof value.pending.name === 'string' && typeof value.pending.code === 'string'));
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
      || card.color !== saved.color || card.bar !== saved.bar;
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
