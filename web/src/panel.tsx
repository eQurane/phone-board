import { useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import type { ObserveMetric } from './dashboard';
import { PagedDashboard, type PageTransition } from './paged-dashboard';
import { panelPageSelection } from './panel-page-selection';
import type { ObserveSpectrum } from './media-cards';
import { mediaCommands, type CommandError } from './media-commands';
import { createPageRotation } from './page-rotation';
import { observePageInteraction } from './page-interaction';
import {
  cardsForView, isMediaMetric, pageForView, panelVisibility, parsePanelUpdate,
  type Card, type Layout, type MediaCommand, type MediaState, type Metrics, type PanelRequest, type ViewOrientation,
} from './model';
import type { ScreenSize } from './preview-screen';
import './panel.css';

declare global {
  interface Window { PhoneBox?: { postMessage(message: string): void } }
}

const landscapeQuery = window.matchMedia('(orientation: landscape)');
let snapshot: {
  transitionDirection?: PageTransition['direction'];
  layout: Layout | null; view: ViewOrientation; metrics: Metrics | null; media: MediaState | null; errors: ReadonlyMap<string, CommandError>;
} = {
  layout: null, view: landscapeQuery.matches ? 'landscape' : 'portrait', metrics: null, media: null, errors: new Map(),
};
const { pageIds, remember, reconcile } = panelPageSelection();
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

function post(message: PanelRequest): boolean {
  if (!window.PhoneBox) return false;
  try {
    window.PhoneBox.postMessage(JSON.stringify(message));
    return true;
  } catch {
    return false;
  }
}

const commands = mediaCommands(post, (cardId, error) => {
  if (snapshot.errors.get(cardId) === error) return;
  const errors = new Map(snapshot.errors);
  if (error) errors.set(cardId, error);
  else errors.delete(cardId);
  snapshot = { ...snapshot, errors };
  notify();
});

function send(cardId: string, command: MediaCommand) {
  const { layout, view, media } = snapshot;
  if (media && layout && cardsForView(layout, view, pageIds[view]).some(card => card.id === cardId && isMediaMetric(card.metric))) {
    commands.send(cardId, layout.version, command);
  }
}

function keepMediaFeedback(before: Card[], after: Card[]) {
  const errors = new Map(snapshot.errors);
  for (const card of before) {
    if (!isMediaMetric(card.metric) || after.some(next => next.id === card.id && next.metric === card.metric)) continue;
    commands.cancel(card.id);
    errors.delete(card.id);
  }
  return errors;
}

const metricViews = new Map<Element, { id: string; orientation: ViewOrientation; visible: boolean }>();
let visibilityActive = false;
let lastVisibility: ReturnType<typeof panelVisibility> | undefined;

function rotationActive() {
  return visibilityActive && document.visibilityState === 'visible';
}

const rotation = createPageRotation(id => {
  if (rotationActive()) selectPage(id, 'rotation');
});
const interaction = observePageInteraction(window, rotation.setInteracting);

function syncRotation() {
  const { layout, view } = snapshot;
  const active = rotationActive();
  rotation.update(layout?.dashboards[view], pageIds[view], active, view);
  if (!active) interaction.reset();
}

function togglePin() {
  rotation.setPinned(!rotation.isPinned());
  snapshot = { ...snapshot };
  notify();
}

function syncVisibility(force = false) {
  if (!visibilityActive || !snapshot.layout) return;
  const intersecting = new Set<string>();
  for (const view of metricViews.values()) {
    if (view.orientation === snapshot.view && view.visible) intersecting.add(view.id);
  }
  const message = panelVisibility(snapshot.layout, document.visibilityState === 'visible', intersecting, snapshot.view, pageIds[snapshot.view]);
  if (!force && lastVisibility?.version === message.version && lastVisibility.visible === message.visible
    && lastVisibility.cards.length === message.cards.length && lastVisibility.cards.every((id, index) => id === message.cards[index])) return;
  if (post(message)) lastVisibility = message;
}

const metricIntersections = new IntersectionObserver(entries => {
  for (const entry of entries) {
    const view = metricViews.get(entry.target);
    if (view) view.visible = entry.isIntersecting && entry.intersectionRatio > 0;
  }
  syncVisibility();
}, { threshold: [0, Number.EPSILON] });

const observeMetric: ObserveMetric = (element, id) => {
  metricViews.set(element, { id, orientation: snapshot.view, visible: false });
  metricIntersections.observe(element);
  return () => {
    metricIntersections.unobserve(element);
    metricViews.delete(element);
    syncVisibility();
  };
};

const spectrumViews = new Map<Element, { orientation: ViewOrientation; pageId?: string; visible: boolean; draw: (bins: number[]) => void }>();
let spectrumRequested = false;

function syncSpectrum() {
  const { layout, view, media } = snapshot;
  const available = media && layout && cardsForView(layout, view, pageIds[view]).some(card => card.metric === 'media.spectrum');
  const visible = !!available && document.visibilityState === 'visible'
    && [...spectrumViews.values()].some(view => view.orientation === snapshot.view && view.pageId === pageIds[snapshot.view] && view.visible);
  if (visible === spectrumRequested) return;
  const sent = post({ type: 'spectrum', visible });
  spectrumRequested = visible && sent;
  if (!spectrumRequested) for (const view of spectrumViews.values()) view.draw([]);
}

const intersections = new IntersectionObserver(entries => {
  for (const entry of entries) {
    const view = spectrumViews.get(entry.target);
    if (!view) continue;
    view.visible = entry.isIntersecting && entry.intersectionRatio >= .01;
    if (!view.visible) view.draw([]);
  }
  syncSpectrum();
}, { threshold: .01 });

const observeSpectrum: ObserveSpectrum = (element, draw) => {
  spectrumViews.set(element, { orientation: snapshot.view, pageId: pageIds[snapshot.view], visible: false, draw });
  intersections.observe(element);
  return () => {
    intersections.unobserve(element);
    spectrumViews.delete(element);
    syncSpectrum();
  };
};

document.addEventListener('visibilitychange', () => {
  syncRotation();
  syncVisibility(document.visibilityState === 'visible');
  syncSpectrum();
});

landscapeQuery.addEventListener('change', event => {
  const view = event.matches ? 'landscape' : 'portrait';
  const { layout } = snapshot;
  const errors = layout ? keepMediaFeedback(cardsForView(layout, snapshot.view, pageIds[snapshot.view]), cardsForView(layout, view, pageIds[view])) : snapshot.errors;
  snapshot = { ...snapshot, view, errors };
  syncRotation();
  syncVisibility();
  syncSpectrum();
  notify();
});

window.addEventListener('message', event => {
  const update = parsePanelUpdate(event.data);
  if (!update) return;
  if (update.type === 'spectrum') {
    if (spectrumRequested) for (const view of spectrumViews.values()) {
      if (view.orientation === snapshot.view && view.pageId === pageIds[snapshot.view] && view.visible) view.draw(update.bins);
    }
    return;
  }
  if (update.type === 'ack') {
    commands.acknowledge(update.id, update.ok);
    return;
  }
  if (update.type === 'foreground') {
    visibilityActive = true;
    syncRotation();
    syncVisibility(true);
    spectrumRequested = false;
    syncSpectrum();
    return;
  }
  if (update.type === 'layout') {
    const sameVersion = snapshot.layout?.version === update.layout.version;
    const previous = snapshot.layout ? cardsForView(snapshot.layout, snapshot.view, pageIds[snapshot.view]) : [];
    rotation.reconcilePinnedPages(update.layout.dashboards);
    reconcile(update.layout);
    const errors = keepMediaFeedback(previous, cardsForView(update.layout, snapshot.view, pageIds[snapshot.view]));
    const hasMedia = Object.values(update.layout.dashboards).some(dashboard =>
      dashboard.pages.some(page => page.cards.some(card => isMediaMetric(card.metric))));
    const media = hasMedia ? snapshot.media : null;
    snapshot = { ...snapshot, layout: update.layout, metrics: sameVersion ? snapshot.metrics : null, media, errors };
    visibilityActive = true;
    syncRotation();
    syncVisibility(!sameVersion);
  }
  if (update.type === 'metrics') snapshot = { ...snapshot, metrics: update.metrics };
  if (update.type === 'media') snapshot = { ...snapshot, media: update.media };
  if (update.type === 'offline') {
    visibilityActive = false;
    syncRotation();
    lastVisibility = undefined;
    commands.reset();
    snapshot = { ...snapshot, metrics: null, media: null, errors: new Map() };
  }
  syncSpectrum();
  notify();
});

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function selectPage(id: string, source: 'manual' | 'rotation' = 'manual') {
  const { layout, view } = snapshot;
  if (!layout || id === pageIds[view] || !layout.dashboards[view].pages.some(page => page.id === id)) return;
  const previous = cardsForView(layout, view, pageIds[view]);
  const errors = keepMediaFeedback(previous, cardsForView(layout, view, id));
  remember(view, id);
  snapshot = { ...snapshot, errors, transitionDirection: source === 'rotation' ? 'next' : undefined };
  syncRotation();
  if (source === 'manual') rotation.manualNavigation();
  syncVisibility();
  syncSpectrum();
  notify();
}

function reportTransition(transition: PageTransition | null) {
  rotation.setTransitioning(transition !== null);
}

function reportWorkArea({ width, height }: ScreenSize) {
  if (width > 0 && height > 0) post({
    type: 'workArea', orientation: snapshot.view,
    viewportWidth: window.innerWidth, viewportHeight: window.innerHeight,
    width, height,
  });
}

function Panel() {
  const { layout, view, metrics, media, errors, transitionDirection } = useSyncExternalStore(subscribe, () => snapshot);
  const controls = window.PhoneBox ? { send, observeSpectrum, errors } : undefined;
  const dashboard = layout?.dashboards[view];
  const pinned = rotation.isPinned();
  return <main className="panel-screen">
    {layout && dashboard && <PagedDashboard key={view} pages={dashboard.pages} pageId={pageForView(layout, view, pageIds[view]).id}
      onPageSelect={id => selectPage(id)} pinned={pinned} navigation={dashboard.navigation} transition={dashboard.transition}
      remainingRotationMs={dashboard.rotation?.enabled ? rotation.remainingMs : undefined}
      transitionDirection={transitionDirection} onTransitionChange={reportTransition}
      onTogglePin={togglePin} showPinControl={dashboard.rotation?.enabled || pinned} landscape={view === 'landscape'}
      monitoring={layout.monitoring} metrics={metrics} media={media}
      mediaControls={controls} observeMetric={observeMetric} onWorkAreaChange={reportWorkArea} />}
  </main>;
}

createRoot(document.getElementById('root')!).render(<Panel />);
