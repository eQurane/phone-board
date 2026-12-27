import { editDashboard, isId, isPageName, moveCard, pageLimit, type Card, type Draft, type Page, type ViewOrientation } from './model.ts';
import { cardsInResponsiveOrder } from './responsive-layout.ts';

export function moveResponsiveCard(draft: Draft, view: ViewOrientation, pageId: string, cardId: string, to: number): Draft {
  const { pages } = draft.dashboards[view];
  const page = pages.find(item => item.id === pageId);
  if (page?.canvas?.mode !== 'responsive' || !Number.isInteger(to)) return draft;
  const ordered = cardsInResponsiveOrder(page.cards, page.responsiveOrder);
  const moved = moveCard(ordered, ordered.findIndex(card => card.id === cardId), to);
  if (ordered === moved) return draft;

  const responsiveOrder = moved.map(card => card.id);
  return editDashboard(draft, view, pages.map(item => item === page ? { ...page, responsiveOrder } : item));
}

export function renamePage(draft: Draft, view: ViewOrientation, id: string, name: string): Draft {
  const { pages } = draft.dashboards[view];
  const page = pages.find(candidate => candidate.id === id);
  const title = name.trim();
  if (!page || title === page.name || !isPageName(title)) return draft;
  return editDashboard(draft, view, pages.map(candidate => candidate.id === id ? { ...candidate, name: title } : candidate));
}

export function movePage(draft: Draft, view: ViewOrientation, id: string, to: number): Draft {
  const { pages } = draft.dashboards[view];
  const from = pages.findIndex(page => page.id === id);
  if (from < 0 || from === to || !Number.isInteger(to) || to < 0 || to >= pages.length) return draft;
  const ordered = pages.slice();
  const [page] = ordered.splice(from, 1);
  ordered.splice(to, 0, page);
  return editDashboard(draft, view, ordered);
}

export function clonePage(source: Page, id: string, cardId: (card: Card) => string): Page {
  const copy = structuredClone(source);
  copy.id = id;
  const copiedIds = new Map<string, string>();
  for (const card of copy.cards) {
    const id = cardId(card);
    copiedIds.set(card.id, id);
    card.id = id;
  }
  if (copy.responsiveOrder) copy.responsiveOrder = copy.responsiveOrder.map(oldId => copiedIds.get(oldId)!);
  return copy;
}

export function insertPage(draft: Draft, view: ViewOrientation, page: Page, afterId?: string): Draft {
  const { pages } = draft.dashboards[view];
  const after = afterId === undefined ? pages.length - 1 : pages.findIndex(candidate => candidate.id === afterId);
  if (pages.length >= pageLimit || after < 0 || !isId(page.id)) return draft;

  const allPages = Object.values(draft.dashboards).flatMap(dashboard => dashboard.pages);
  if (allPages.some(candidate => candidate.id === page.id)) return draft;
  const occupied = new Set(allPages.flatMap(candidate => candidate.cards.map(card => card.id)));
  for (const card of page.cards) {
    if (!isId(card.id) || occupied.has(card.id)) return draft;
    occupied.add(card.id);
  }

  const index = after + 1;
  return editDashboard(draft, view, [...pages.slice(0, index), page, ...pages.slice(index)]);
}

export function addPage(draft: Draft, view: ViewOrientation, id: string): Draft {
  return insertPage(draft, view, { id, name: `Страница ${draft.dashboards[view].pages.length + 1}`, cards: [] });
}

export function removePage(draft: Draft, view: ViewOrientation, id: string): Draft {
  const { pages } = draft.dashboards[view];
  if (pages.length <= 1 || !pages.some(page => page.id === id)) return draft;
  return editDashboard(draft, view, pages.filter(page => page.id !== id));
}
