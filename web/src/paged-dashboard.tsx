import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type PointerEvent } from 'react';
import { Dashboard } from './dashboard';
import { runNavigationButton } from './navigation-cards';
import type { Page } from './model';
import { createPageSwipe, type PageTransition, type SwipePreview } from './swipe-navigation';
import './paged-dashboard.css';

export type { PageTransition } from './swipe-navigation';

type PageSelection = {
  pages: readonly Page[];
  pageId: string;
  onPageSelect: (id: string) => void;
  pinned?: boolean;
  onTogglePin?: () => void;
};

export function PageNavigation({ pages, pageId, onPageSelect, pinned = false, onTogglePin }: PageSelection) {
  if (pages.length < 2) return null;
  return <nav className="page-navigation" aria-label="Страницы">
    {pages.map(page => <button key={page.id} type="button" className="page-indicator"
      aria-label={page.name} title={page.name} aria-current={pageId === page.id ? 'page' : undefined}
      onClick={() => onPageSelect(page.id)}><span aria-hidden="true" /></button>)}
    {onTogglePin && <button type="button" className="page-pin" aria-pressed={pinned} onClick={onTogglePin}>
      Закрепить
    </button>}
  </nav>;
}

type ReportTransition = (transition: PageTransition | null) => void;
type ActiveSwipe = {
  pointerId: number;
  recognizer: NonNullable<ReturnType<typeof createPageSwipe>>;
  pages: readonly Page[];
  sourcePageId: string;
  transition?: PageTransition;
  reportTransition?: ReportTransition;
};

export function PagedDashboard({ pages, pageId, onPageSelect, pinned, onTogglePin, showPinControl = true, onTransitionChange, ...dashboard }:
  PageSelection & Omit<ComponentProps<typeof Dashboard>, 'cards' | 'navigation' | 'canvas' | 'onNavigationButton' | 'navigationPinned' | 'responsiveOrder' | 'onResponsiveReorder'> & {
    onTransitionChange?: ReportTransition; showPinControl?: boolean;
  }) {
  const page = pages.find(candidate => candidate.id === pageId) ?? pages[0];
  const viewport = useRef<HTMLDivElement>(null);
  const active = useRef<ActiveSwipe | null>(null);
  const [swipe, setSwipe] = useState<SwipePreview>();

  function endSwipe(targetPageId?: string) {
    const gesture = active.current;
    if (!gesture) return;
    active.current = null;
    setSwipe(undefined);
    if (viewport.current?.hasPointerCapture(gesture.pointerId)) viewport.current.releasePointerCapture(gesture.pointerId);
    if (targetPageId) onPageSelect(targetPageId);
    if (gesture.transition) gesture.reportTransition?.(null);
  }

  useLayoutEffect(() => {
    if (active.current && (active.current.pages !== pages || active.current.sourcePageId !== page.id)) endSwipe();
  });
  useEffect(() => () => {
    const gesture = active.current;
    if (gesture?.transition) gesture.reportTransition?.(null);
  }, []);

  function start(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0 || active.current) return;
    if (event.target instanceof Element && event.target.closest(
      'button, input, select, textarea, a[href], label, [contenteditable]:not([contenteditable="false"]), [role="button"], [role="slider"]',
    )) return;

    const recognizer = createPageSwipe(pages, page.id, event, event.currentTarget.getBoundingClientRect().width);
    if (!recognizer) return;
    active.current = { pointerId: event.pointerId, recognizer, pages, sourcePageId: page.id, reportTransition: onTransitionChange };
    if (event.pointerType === 'mouse') event.currentTarget.setPointerCapture(event.pointerId);
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const gesture = active.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    if (event.pointerType === 'mouse' && event.buttons === 0) {
      endSwipe();
      return;
    }
    const preview = gesture.recognizer.move(event);
    if (!preview) return;
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.setPointerCapture(event.pointerId);

    setSwipe(preview);
    const { sourcePageId, targetPageId, direction } = preview;
    if (gesture.transition?.targetPageId !== targetPageId || gesture.transition.direction !== direction) {
      gesture.transition = { sourcePageId, targetPageId, direction };
      gesture.reportTransition?.(gesture.transition);
    }
  }

  function finish(event: PointerEvent<HTMLDivElement>, complete: boolean) {
    const gesture = active.current;
    if (gesture?.pointerId !== event.pointerId) return;
    endSwipe(complete ? gesture.recognizer.finish(event) : undefined);
  }

  function select(id: string) {
    endSwipe();
    onPageSelect(id);
  }

  const target = swipe?.sourcePageId === page.id ? pages.find(candidate => candidate.id === swipe.targetPageId) : undefined;
  const layers = [{ page, offset: target && swipe ? swipe.offset : 0, incoming: false }];
  if (target && swipe) {
    layers.push({ page: target, offset: swipe.offset + (swipe.direction === 'next' ? 1 : -1), incoming: true });
  }

  return <div className={pages.length > 1 ? 'paged-dashboard has-pages' : 'paged-dashboard'}>
    <div className="paged-dashboard-viewport" ref={viewport}
      onPointerDown={start} onPointerMove={move} onPointerUp={event => finish(event, true)}
      onPointerCancel={event => finish(event, false)}
      onLostPointerCapture={event => { if (event.target === event.currentTarget) finish(event, false); }}>
      {layers.map(layer => <div className="paged-dashboard-layer" key={layer.page.id} data-page-id={layer.page.id}
        inert={layer.incoming} style={layer.offset ? { transform: `translateX(${layer.offset * 100}%)` } : undefined}>
        <Dashboard {...dashboard} cards={layer.page.cards} canvas={layer.page.canvas} responsiveOrder={layer.page.responsiveOrder}
          navigationPinned={!!pinned} onNavigationButton={button => runNavigationButton(
            button, pages, layer.page.id, { select, togglePin: onTogglePin },
          )}
          onWorkAreaChange={layer.incoming ? undefined : dashboard.onWorkAreaChange} />
      </div>)}
    </div>
    <PageNavigation pages={pages} pageId={page.id} onPageSelect={select} pinned={pinned} onTogglePin={showPinControl ? onTogglePin : undefined} />
  </div>;
}
