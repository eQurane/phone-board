import { arrangeCards, positionAutomaticCards } from './geometry.ts';
import { adaptNavigationForPageCopy, countUnavailableNavigationTargets } from './navigation-cards.ts';
import { editDashboard, isId, isPageName, moveCard, pageLimit, type Card, type Draft, type Page, type ViewOrientation } from './model.ts';
import { defaultPageCanvas } from './page-canvas.ts';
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
    const nextCardId = cardId(card);
    copiedIds.set(card.id, nextCardId);
    card.id = nextCardId;
    for (const layer of card.widget?.layers ?? []) {
      if (layer.targetPageId === source.id) layer.targetPageId = id;
    }
    if (card.navigation?.action === 'page' && card.navigation.targetPageId === source.id) {
      card.navigation.targetPageId = id;
    }
  }
  if (copy.responsiveOrder) copy.responsiveOrder = copy.responsiveOrder.map(oldId => copiedIds.get(oldId)!);
  return copy;
}

export type PageCopyMode = 'adapt' | 'relative' | 'keepCanvas';

export function copyPageToOrientation(source: Page, view: ViewOrientation, mode: PageCopyMode,
  destinationPages: readonly Page[], id: string, cardId: (card: Card) => string, gap?: number): Page {
  const copy = adaptNavigationForPageCopy(clonePage(source, id, cardId), destinationPages);
  const originalCanvas = source.canvas ?? defaultPageCanvas(view);
  const target = view === 'portrait' ? 'landscape' : 'portrait';
  const { width, height } = defaultPageCanvas(target);
  const canvas = mode === 'keepCanvas' ? { ...originalCanvas, mode: 'fit' as const }
    : { ...originalCanvas, width, height };

  if (mode === 'adapt') {
    // Automatic cards already use the target orientation's grid.
    const cards = copy.cards[0]?.rect
      ? arrangeCards(copy.cards.map(({ rect, ...card }) => card), target === 'landscape') : copy.cards;
    return { ...copy, cards, canvas };
  }

  // Rects are normalized to the canvas, so reusing them preserves the proportions.
  const cards = positionAutomaticCards(copy.cards, view === 'landscape', originalCanvas.width, originalCanvas.height, gap);
  return { ...copy, cards, canvas };
}

export function insertPage(draft: Draft, view: ViewOrientation, page: Page, afterId?: string): Draft {
  const { pages } = draft.dashboards[view];
  const after = afterId === undefined ? pages.length - 1 : pages.findIndex(candidate => candidate.id === afterId);
  if (pages.length >= pageLimit || after < 0 || !isId(page.id)
    || countUnavailableNavigationTargets(page, pages)) return draft;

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

export type PageLinkResolution = { type: 'delete' } | { type: 'redirect'; targetPageId: string };

function linksToPage(card: Card, id: string): number {
  return Number(card.navigation?.targetPageId === id)
    + (card.widget?.layers.filter(layer=>layer.targetPageId === id).length ?? 0);
}

export function countPageLinks(pages: readonly Page[], targetPageId: string): number {
  return pages.reduce((total, page) => page.id === targetPageId ? total
    : total + page.cards.reduce((sum,card)=>sum + linksToPage(card,targetPageId),0), 0);
}

export function removePage(draft: Draft, view: ViewOrientation, id: string, resolution?: PageLinkResolution): Draft {
  const { pages } = draft.dashboards[view];
  if (pages.length <= 1 || !pages.some(page => page.id === id)) return draft;
  const remaining = pages.filter(page => page.id !== id);
  if (!countPageLinks(pages, id)) return editDashboard(draft, view, remaining);
  if (!resolution || (resolution.type === 'redirect' && !remaining.some(page => page.id === resolution.targetPageId))) return draft;

  return editDashboard(draft, view, remaining.map(page => {
    if (!page.cards.some(card => linksToPage(card, id))) return page;
    const cards = page.cards.flatMap((card): Card[] => {
      if (!linksToPage(card,id)) return [card];
      if (!card.widget) return resolution.type === 'delete' ? []
        : [{...card,navigation:{...card.navigation!,targetPageId:resolution.targetPageId}}];
      const overrides = {...card.overrides};
      const layers = card.widget.layers.flatMap(layer => {
        if (layer.targetPageId !== id) return [layer];
        if (resolution.type === 'redirect') return [{...layer,targetPageId:resolution.targetPageId}];
        for (const field of layer.open) delete overrides[layer.id + ':' + field];
        return [];
      });
      return [{...card,widget:{...card.widget,layers},overrides:Object.keys(overrides).length ? overrides : undefined}];
    });
    const responsiveOrder = page.responsiveOrder?.filter(cardId => cards.some(card => card.id === cardId));
    return { ...page, cards, ...(responsiveOrder && { responsiveOrder }) };
  }));
}
