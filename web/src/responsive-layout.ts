import type { Card } from './model';
import type { ScreenSize } from './preview-screen';

export function cardsInResponsiveOrder(cards: Card[], order?: readonly string[]): Card[] {
  if (!order) return cards;
  const remaining = new Map(cards.map(card => [card.id, card]));
  const ordered: Card[] = [];
  for (const id of order) {
    const card = remaining.get(id);
    if (card) {
      ordered.push(card);
      remaining.delete(id);
    }
  }
  return [...ordered, ...remaining.values()];
}

export function isResponsiveOrder(order: unknown, cards: readonly Card[]): order is string[] {
  if (!Array.isArray(order) || order.length !== cards.length) return false;
  const ids = new Set(cards.map(card => card.id));
  return order.every(id => ids.delete(id)) && ids.size === 0;
}

export function responsiveGrid(area: ScreenSize, cardCount: number) {
  const gap = 10;
  const minimumWidth = 180;
  const minimumHeight = 180;
  const columns = Math.max(1, Math.min(cardCount, Math.floor((area.width + gap) / (minimumWidth + gap))));
  const rows = Math.ceil(cardCount / columns);
  const gutters = Math.max(0, rows - 1) * gap;
  const rowHeight = Math.max(minimumHeight, (area.height - gutters) / Math.max(1, rows));
  return { columns, rowHeight, gap, contentHeight: rows * rowHeight + gutters };
}
