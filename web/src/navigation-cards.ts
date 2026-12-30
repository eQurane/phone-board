import type { Page } from './model.ts';
import type { Widget } from './widgets.ts';

export const navigationMetric = 'navigation.button';
export const navigationActions = ['page', 'next', 'previous', 'togglePin'] as const;
export const navigationIcons = ['none', 'arrowRight', 'arrowLeft', 'pin'] as const;
export const navigationSizes = ['small', 'medium', 'large'] as const;
export type NavigationAction = typeof navigationActions[number];
export type NavigationIcon = typeof navigationIcons[number];
export type NavigationSize = typeof navigationSizes[number];
export type NavigationButton = {
  action: NavigationAction;
  icon: NavigationIcon;
  size: NavigationSize;
  targetPageId?: string;
};

export const defaultNavigationButton = { action: 'next', icon: 'arrowRight', size: 'medium' } satisfies NavigationButton;

export function isNavigationButton(value: unknown, pages: ReadonlySet<string>): value is NavigationButton {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const button = value as Record<string, unknown>;
  if (!navigationActions.some(action => action === button.action)
    || !navigationIcons.some(icon => icon === button.icon)
    || !navigationSizes.some(size => size === button.size)) return false;
  if (button.action === 'page') {
    return Object.keys(button).length === 4 && typeof button.targetPageId === 'string' && pages.has(button.targetPageId);
  }
  return Object.keys(button).length === 3 && button.targetPageId === undefined;
}

export function sameNavigationButton(first?: NavigationButton, second?: NavigationButton): boolean {
  return first === second || (!!first && !!second && first.action === second.action && first.icon === second.icon
    && first.size === second.size && first.targetPageId === second.targetPageId);
}

function targetUnavailable(button: {action?:string;targetPageId?:string} | undefined, pageId: string, destinationPages: readonly Page[]): boolean {
  return button?.action === 'page' && button.targetPageId !== pageId
    && !destinationPages.some(page => page.id === button.targetPageId);
}

export function countUnavailableNavigationTargets(page: Page, destinationPages: readonly Page[]): number {
  return page.cards.reduce((n,card) => n + Number(targetUnavailable(card.navigation,page.id,destinationPages))
    + (card.widget?.layers.filter(layer=>targetUnavailable(layer,page.id,destinationPages)).length ?? 0),0);
}

export function adaptWidgetLinks(widget:Widget, pages:readonly Page[], pageId=''):Widget {
  if (!widget.layers.some(l=>targetUnavailable(l,pageId,pages))) return widget;
  return {...widget,layers:widget.layers.map(layer=>targetUnavailable(layer,pageId,pages)
    ? {...layer,action:'next',targetPageId:undefined} : layer)};
}

export function adaptNavigationForPageCopy(copy: Page, destinationPages: readonly Page[]): Page {
  const cards = copy.cards.map(card => {
    if (card.widget) return {...card,widget:adaptWidgetLinks(card.widget,destinationPages,copy.id)};
    const button = card.navigation;
    if (!button || !targetUnavailable(button, copy.id, destinationPages)) return card;
    return { ...card, navigation: { action: 'next' as const, icon: button.icon, size: button.size } };
  });
  return { ...copy, cards };
}

export function runNavigationButton(button: Pick<NavigationButton, 'action' | 'targetPageId'>,
  pages: readonly Pick<Page, 'id'>[], pageId: string,
  { select, togglePin }: { select: (id: string, direction?: 'next' | 'previous') => void; togglePin?: () => void }) {
  if (button.action === 'togglePin') {
    togglePin?.();
    return;
  }
  if (button.action === 'page') {
    const target = button.targetPageId;
    if (target && target !== pageId && pages.some(page => page.id === target)) select(target);
    return;
  }
  const index = pages.findIndex(page => page.id === pageId);
  if (index < 0 || pages.length < 2) return;
  const step = button.action === 'previous' ? -1 : 1;
  select(pages[(index + step + pages.length) % pages.length].id, button.action);
}
