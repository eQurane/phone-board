import type { Card, Rect } from './model';

const extent = 1000;
const minimum = 150;
const step = 25;
const gap = 12;

function bound(value: number, low: number, high: number): number {
  return Number.isNaN(value) ? low : Math.min(high, Math.max(low, Math.round(value)));
}

export function clampRect(rect: Rect, previous?: Rect): Rect {
  const w = bound(rect.w, Math.min(previous?.w ?? minimum, minimum), extent);
  const h = bound(rect.h, Math.min(previous?.h ?? minimum, minimum), extent);
  return { x: bound(rect.x, 0, extent - w), y: bound(rect.y, 0, extent - h), w, h };
}

function shift(value: number, delta: number, low: number, high: number, snap: boolean) {
  if (delta === 0) return value;
  const next = value + delta;
  if (next <= low) return low;
  if (next >= high) return high;
  return bound(snap ? Math.round(next / step) * step : next, low, high);
}

export function adjustRect(rect: Rect, dx: number, dy: number, resize: boolean, snap: boolean): Rect {
  if (resize) return {
    ...rect,
    w: shift(rect.w, dx, Math.min(rect.w, minimum), extent - rect.x, snap),
    h: shift(rect.h, dy, Math.min(rect.h, minimum), extent - rect.y, snap),
  };
  return {
    ...rect,
    x: shift(rect.x, dx, 0, extent - rect.w, snap),
    y: shift(rect.y, dy, 0, extent - rect.h, snap),
  };
}

function gridRect(index: number, count: number, columns: number): Rect {
  const rows = Math.ceil(count / columns);
  const row = Math.floor(index / columns);
  const column = index % columns;
  const rowColumns = Math.min(columns, count - row * columns);
  const x = Math.round(column * extent / rowColumns);
  const y = Math.round(row * extent / rows);
  const right = Math.round((column + 1) * extent / rowColumns) - (column + 1 < rowColumns ? gap : 0);
  const bottom = Math.round((row + 1) * extent / rows) - (row + 1 < rows ? gap : 0);
  return { x, y, w: right - x, h: bottom - y };
}

function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

function findSpace(occupied: Rect[]): Rect | undefined {
  const starts = (edges: number[]) => [0, ...edges.filter(edge => edge <= extent - minimum).sort((a, b) => a - b)];
  const xs = starts(occupied.map(rect => rect.x + rect.w));
  const ys = starts(occupied.map(rect => rect.y + rect.h));
  for (const y of ys) {
    for (const x of xs) {
      const candidate = { x, y, w: minimum, h: minimum };
      if (!occupied.some(rect => overlaps(rect, candidate))) return candidate;
    }
  }
}

export function arrangeCards(cards: Card[], landscape: boolean): Card[] {
  if (cards.every(card => card.rect)) return cards;
  const columns = Math.min(cards.length, landscape ? 3 : 2);
  const proposed = cards.map((_, index) => gridRect(index, cards.length, columns));
  const occupied = cards.flatMap(card => card.rect ? [card.rect] : []);
  const free = (rect: Rect) => !occupied.some(other => overlaps(other, rect));

  return cards.map((card, index) => {
    if (card.rect) return card;
    const preferred = proposed[index];
    const rect = free(preferred) ? preferred : proposed.find(free) ?? findSpace(occupied) ?? preferred;
    occupied.push(rect);
    return { ...card, rect };
  });
}

// The automatic grid uses equal tracks, including on a partially filled last row.
export function positionAutomaticCards(cards: Card[], landscape: boolean, width: number, height: number, gap?: number): Card[] {
  if (!cards.length || cards[0].rect) return cards;
  const columns = Math.min(cards.length, landscape ? 3 : 2);
  const rows = Math.ceil(cards.length / columns);
  const gutter = gap ?? Math.min(10, width * .02, height * .02);
  // Preserve even dense tracks. Only cap gaps that would leave less than one stored unit per cell.
  const horizontalGap = columns === 1 ? 0 : Math.min(gutter, width * (1 - columns / extent) / (columns - 1));
  const verticalGap = rows === 1 ? 0 : Math.min(gutter, height * (1 - rows / extent) / (rows - 1));
  const cellWidth = (width - (columns - 1) * horizontalGap) / columns;
  const cellHeight = (height - (rows - 1) * verticalGap) / rows;
  return cards.map((card, index) => {
    const left = index % columns * (cellWidth + horizontalGap);
    const top = Math.floor(index / columns) * (cellHeight + verticalGap);
    const x = Math.round(left / width * extent);
    const y = Math.round(top / height * extent);
    const w = Math.round((left + cellWidth) / width * extent) - x;
    const h = Math.round((top + cellHeight) / height * extent) - y;
    return { ...card, rect: { x, y, w, h } };
  });
}
