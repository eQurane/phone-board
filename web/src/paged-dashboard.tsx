import { useContext, useLayoutEffect, useRef, useState, type ComponentProps, type CSSProperties, type PointerEvent } from 'react';
import { Dashboard } from './dashboard';
import { runNavigationButton } from './navigation-cards';
import type { Page } from './model';
import { defaultDashboardNavigation, type DashboardNavigation } from './navigation-settings';
import { PageNavigation } from './page-navigation';
import { createPageSwipe, type PageTransition, type SwipePreview } from './swipe-navigation';
import { defaultWorkspace } from './page-appearance';
import { cutoutStyle, noCutoutInsets, PreviewSafeInsets } from './workspace-insets';
import { defaultDashboardTransition, type DashboardTransition } from './transition-settings';
import './paged-dashboard.css';

export type { PageTransition } from './swipe-navigation';

type PageSelection = {
  pages: readonly Page[];
  pageId: string;
  onPageSelect: (id: string) => void;
  pinned?: boolean;
  onTogglePin?: () => void;
};

type ReportTransition = (transition: PageTransition | null) => void;
type ActiveSwipe = {
  pointerId: number;
  recognizer: NonNullable<ReturnType<typeof createPageSwipe>>;
  pages: readonly Page[];
  sourcePageId: string;
};

type AnimatedTransition = PageTransition & DashboardTransition;
type DisplayedSelection = {
  pages: readonly Page[];
  page: Page;
  swipeTargetId?: string;
  buttonTarget?: { id: string; direction: PageTransition['direction'] };
  animation?: AnimatedTransition;
};

function pageDirection(pages: readonly Page[], source: Page, target: Page): PageTransition['direction'] {
  const from = pages.indexOf(source);
  const to = pages.indexOf(target);
  if (pages.length > 2 && from === pages.length - 1 && to === 0) return 'next';
  if (pages.length > 2 && from === 0 && to === pages.length - 1) return 'previous';
  return to > from ? 'next' : 'previous';
}

export function PagedDashboard({ pages, pageId, onPageSelect, pinned, onTogglePin, showPinControl = true, onTransitionChange,
  navigation = defaultDashboardNavigation, remainingRotationMs, transition = defaultDashboardTransition, transitionDirection, safeInsets, ...dashboard }:
  PageSelection & Omit<ComponentProps<typeof Dashboard>, 'cards' | 'navigation' | 'canvas' | 'pageName' | 'appearance' | 'onNavigationButton' | 'navigationPinned' | 'responsiveOrder' | 'onResponsiveReorder'> & {
    onTransitionChange?: ReportTransition;
    showPinControl?: boolean;
    navigation?: DashboardNavigation;
    remainingRotationMs?: () => number | undefined;
    transition?: DashboardTransition;
    transitionDirection?: PageTransition['direction'];
  }) {
  const previewInsets = useContext(PreviewSafeInsets);
  const page = pages.find(candidate => candidate.id === pageId) ?? pages[0];
  const showNavigation = pages.length > 1 && navigation.visibility !== 'hidden';
  const reserveNavigation = showNavigation && navigation.visibility === 'always' && navigation.placement === 'separate';
  const surface = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const active = useRef<ActiveSwipe | null>(null);
  const reported = useRef<{ transition: PageTransition; report: ReportTransition } | null>(null);
  const [swipe, setSwipe] = useState<SwipePreview>();
  const [selection, setSelection] = useState<DisplayedSelection>({ pages, page });

  if (selection.pages !== pages || selection.page !== page) {
    const animation = selection.pages === pages && selection.swipeTargetId !== page.id && transition.effect !== 'none'
      ? { ...transition, sourcePageId: selection.page.id, targetPageId: page.id,
        direction: selection.buttonTarget?.id === page.id ? selection.buttonTarget.direction
          : transitionDirection ?? pageDirection(pages, selection.page, page) }
      : undefined;
    // Keep the old keyed layer mounted when the parent changes the selected page.
    setSelection({ pages, page, animation });
    setSwipe(undefined);
  }

  function endSwipe(targetPageId?: string) {
    const gesture = active.current;
    if (!gesture) return;
    active.current = null;
    setSwipe(undefined);
    if (viewport.current?.hasPointerCapture(gesture.pointerId)) viewport.current.releasePointerCapture(gesture.pointerId);
    if (targetPageId) {
      setSelection(current => ({ ...current, swipeTargetId: targetPageId }));
      onPageSelect(targetPageId);
    }
  }

  useLayoutEffect(() => {
    if (active.current && (active.current.pages !== pages || active.current.sourcePageId !== page.id)) endSwipe();
  });

  function start(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0 || active.current || selection.animation) return;
    if (event.target instanceof Element && event.target.closest(
      'button, input, select, textarea, a[href], label, [contenteditable]:not([contenteditable="false"]), [role="button"], [role="slider"]',
    )) return;

    const recognizer = createPageSwipe(pages, page.id, event, event.currentTarget.getBoundingClientRect().width);
    if (!recognizer) return;
    active.current = { pointerId: event.pointerId, recognizer, pages, sourcePageId: page.id };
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
  }

  function finish(event: PointerEvent<HTMLDivElement>, complete: boolean) {
    const gesture = active.current;
    if (gesture?.pointerId !== event.pointerId) return;
    endSwipe(complete ? gesture.recognizer.finish(event) : undefined);
  }

  function select(id: string, direction?: PageTransition['direction']) {
    endSwipe();
    if (direction) setSelection(current => ({ ...current, buttonTarget: { id, direction } }));
    onPageSelect(id);
  }

  const animation = selection.animation;
  const visibleTransition = animation ?? swipe;
  useLayoutEffect(() => {
    if (!visibleTransition) {
      const previous = reported.current;
      reported.current = null;
      previous?.report(null);
      return;
    }
    const { sourcePageId, targetPageId, direction } = visibleTransition;
    const previous = reported.current?.transition;
    if (previous?.sourcePageId === sourcePageId && previous.targetPageId === targetPageId
      && previous.direction === direction) return;
    if (onTransitionChange) {
      const next = { sourcePageId, targetPageId, direction };
      reported.current = { transition: next, report: onTransitionChange };
      onTransitionChange(next);
    }
  });
  useLayoutEffect(() => () => {
    const previous = reported.current;
    reported.current = null;
    previous?.report(null);
  }, []);

  const source = animation ? pages.find(candidate => candidate.id === animation.sourcePageId)! : page;
  const target = swipe ? pages.find(candidate => candidate.id === swipe.targetPageId) : undefined;
  const layers: { page: Page; style?: CSSProperties; inert?: boolean }[] = [{ page: source }];
  if (animation) {
    const timing = `${animation.durationMs}ms ease-in-out both`;
    const forward = animation.direction === 'next';
    const outgoing = animation.effect === 'slide' ? {
      '--page-slide-end': forward ? '-100%' : '100%', animation: `page-slide-out ${timing}`,
    } as CSSProperties : undefined;
    const incoming = animation.effect === 'slide' ? {
      '--page-slide-start': forward ? '100%' : '-100%', animation: `page-slide-in ${timing}`,
    } as CSSProperties : { animation: `page-fade-in ${timing}` };
    layers[0] = { page: source, style: outgoing, inert: true };
    layers.push({ page, style: incoming, inert: true });
  } else if (swipe && target) {
    layers[0].style = { transform: `translateX(${swipe.offset * 100}%)` };
    const targetOffset = swipe.offset + (swipe.direction === 'next' ? 1 : -1);
    layers.push({ page: target, inert: true, style: { transform: `translateX(${targetOffset * 100}%)` } });
  }

  return <div ref={surface} className={pages.length > 1 ? 'paged-dashboard has-pages' : 'paged-dashboard'}
    style={cutoutStyle(safeInsets ?? previewInsets, (dashboard.workspace ?? defaultWorkspace).avoidCutout)}
    data-reserved-navigation={reserveNavigation ? navigation.position : undefined}>
    <div className="paged-dashboard-viewport" ref={viewport}
      onPointerDown={start} onPointerMove={move} onPointerUp={event => finish(event, true)}
      onPointerCancel={event => finish(event, false)}
      onLostPointerCapture={event => { if (event.target === event.currentTarget) finish(event, false); }}>
      {layers.map(layer => <div className="paged-dashboard-layer" key={layer.page.id} data-page-id={layer.page.id}
        inert={layer.inert} style={layer.style} onAnimationEnd={event => {
          if (event.target === event.currentTarget && animation?.targetPageId === layer.page.id) {
            setSelection(current => current.animation === animation ? { ...current, animation: undefined } : current);
          }
        }}>
        <Dashboard {...dashboard} safeInsets={noCutoutInsets} pageName={layer.page.name} appearance={layer.page.appearance}
          cards={layer.page.cards} canvas={layer.page.canvas} responsiveOrder={layer.page.responsiveOrder}
          navigationPinned={!!pinned} onNavigationButton={button => runNavigationButton(
            button, pages, layer.page.id, { select, togglePin: onTogglePin },
          )}
          onWorkAreaChange={layer.page.id === page.id ? dashboard.onWorkAreaChange : undefined} />
      </div>)}
    </div>
    {showNavigation && <PageNavigation pages={pages} pageId={page.id} onPageSelect={select} settings={navigation}
      surface={surface} pinned={pinned} onTogglePin={showPinControl ? onTogglePin : undefined}
      remainingRotationMs={remainingRotationMs} />}
  </div>;
}
