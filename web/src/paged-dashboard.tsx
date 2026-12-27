import { Dashboard } from './dashboard';
import type { ComponentProps } from 'react';
import type { Page } from './model';

type PageSelection = {
  pages: readonly Page[];
  pageId: string;
  onPageSelect: (id: string) => void;
};

export function PageNavigation({ pages, pageId, onPageSelect }: PageSelection) {
  if (pages.length < 2) return null;
  return <nav className="page-navigation" aria-label="Страницы">
    {pages.map(page => <button key={page.id} type="button" className="page-indicator"
      aria-label={page.name} title={page.name} aria-current={pageId === page.id ? 'page' : undefined}
      onClick={() => onPageSelect(page.id)}><span aria-hidden="true" /></button>)}
  </nav>;
}

export function PagedDashboard({ pages, pageId, onPageSelect, ...dashboard }:
  PageSelection & Omit<ComponentProps<typeof Dashboard>, 'cards' | 'navigation' | 'responsiveOrder' | 'onResponsiveReorder'>) {
  const page = pages.find(candidate => candidate.id === pageId) ?? pages[0];
  return <Dashboard {...dashboard} key={page.id} cards={page.cards} canvas={page.canvas} responsiveOrder={page.responsiveOrder}
    navigation={pages.length > 1 && <PageNavigation pages={pages} pageId={page.id} onPageSelect={onPageSelect} />} />;
}
