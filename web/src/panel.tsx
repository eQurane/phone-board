import { useLayoutEffect, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { Dashboard, type ObserveMetric } from './dashboard';
import { PagedDashboard, type PageTransition } from './paged-dashboard';
import { firstPageOnly, panelPageSelection } from './panel-page-selection';
import { isLive, panelPublication } from './panel-publication';
import { type DiscordPanelCommand, type DiscordPanelState } from './discord';
import { mediaCommands, type CommandError } from './media-commands';
import { createPageRotation } from './page-rotation';
import { observePageInteraction } from './page-interaction';
import {
  cardsForView, hasDiscordCards, isMediaMetric, usesMedia, usesDiscord, pageForView, panelVisibility, parsePanelUpdate,
  type Card, type Layout, type MediaCommand, type MediaState, type Metrics, type PanelRequest, type ViewOrientation,
} from './model';
import type { PanelScreen } from './panel-screen';
import type { ScreenSize } from './preview-screen';
import './panel.css';

declare global {
  interface Window { PhoneBoard?: { postMessage(message: string): void } }
}

const landscapeQuery = window.matchMedia('(orientation: landscape)');
let snapshot: {
  screen?: PanelScreen;
  transitionDirection?: PageTransition['direction'];
  discord: DiscordPanelState | null;
  pending: ReadonlySet<string>;
  layout: Layout | null; view: ViewOrientation; metrics: Metrics | null; media: MediaState | null; errors: ReadonlyMap<string, CommandError>;
} = {
  layout: null, view: landscapeQuery.matches ? 'landscape' : 'portrait', metrics: null, media: null, discord: null, errors: new Map(), pending: new Set(),
};
const readOnly = !window.PhoneBoard;
const memoryOnly = () => ({ getItem: () => null, setItem: () => {} });
const publishedPages = panelPageSelection(readOnly ? memoryOnly : undefined);
let { pageIds, remember, reconcile } = publishedPages;
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

function post(message: PanelRequest): boolean {
  if (!window.PhoneBoard) return false;
  try {
    window.PhoneBoard.postMessage(JSON.stringify(message));
    return true;
  } catch {
    return false;
  }
}

const commands = mediaCommands(post, (cardId, error) => {
  if (snapshot.errors.get(cardId) === error && !snapshot.pending.has(cardId)) return;
  const pending = new Set(snapshot.pending);
  pending.delete(cardId);
  const errors = new Map(snapshot.errors);
  if (error) errors.set(cardId, error);
  else errors.delete(cardId);
  snapshot = { ...snapshot, errors, pending };
  notify();
});

function send(cardId: string, command: MediaCommand) {
  const { layout, view } = snapshot;
  if ((command.action === 'lockComputer' || snapshot.media) && rotationActive() && layout && lastVisibility?.version === layout.version
    && lastVisibility.cards.includes(cardId) && !snapshot.pending.has(cardId)
    && cardsForView(layout, view, pageIds[view]).some(card => card.id === cardId && (card.widget || isMediaMetric(card.metric)))) {
    commands.send(cardId, layout.version, command);
  }
}

function sendDiscord(cardId: string, command: DiscordPanelCommand) {
  const { layout, view, discord } = snapshot;
  if (rotationActive() && layout && lastVisibility?.version === layout.version && visibleDiscordCards.has(cardId)
    && !snapshot.pending.has(cardId) && discord?.status === 'connected' && discord.revision === command.revision
    && cardsForView(layout, view, pageIds[view]).some(card => card.id === cardId && usesDiscord(card))) {
    const errors = new Map(snapshot.errors);
    errors.delete(cardId);
    snapshot = { ...snapshot, pending: new Set(snapshot.pending).add(cardId), errors };
    notify();
    commands.send(cardId, layout.version, command);
  }
}

function keepCommandFeedback(before: Card[], after: Card[], resetDiscord = false) {
  const errors = new Map(snapshot.errors);
  const pending = new Set(snapshot.pending);
  for (const card of before) {
    const discord = usesDiscord(card);
    if (!card.widget && !isMediaMetric(card.metric) && !discord) continue;
    if (!(resetDiscord && discord) && after.some(next => next.id === card.id && next.metric === card.metric)) continue;
    commands.cancel(card.id);
    errors.delete(card.id);
    pending.delete(card.id);
  }
  return { errors, pending };
}

type ObservedCard = { orientation: ViewOrientation; pageId: string; visible?: boolean; id: string };
const cardViews = new Map<Element, ObservedCard>();
let visibilityActive = false;
let lastVisibility: ReturnType<typeof panelVisibility> | undefined;
let visibleDiscordCards = new Set<string>();
let pageTransition: PageTransition | null = null;
let visibilityFrame = 0;

function rotationActive() {
  return visibilityActive && document.visibilityState === 'visible';
}

const makeRotation = () => createPageRotation(id => {
  if (rotationActive()) selectPage(id, 'rotation');
});
const publishedRotation = makeRotation();
let rotation = publishedRotation;
const publication = panelPublication(applyPublication, () => rotation.isInteracting() || pageTransition !== null);
const interaction = observePageInteraction(window, active => {
  if (!active) publication.settle();
  rotation.setInteracting(active);
});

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

function displayedPageIds() {
  return pageTransition
    ? [pageTransition.sourcePageId, pageTransition.targetPageId]
    : [pageIds[snapshot.view]];
}

function displayedCardViews(pages = displayedPageIds()) {
  return [...cardViews.values()].filter(card => card.orientation === snapshot.view && pages.includes(card.pageId));
}

function syncVisibility() {
  const { layout, view } = snapshot;
  const screenVisible = rotationActive();
  const pages = displayedPageIds();
  const cards = displayedCardViews(pages);
  // React can keep one layer mounted while the viewport moves to the other.
  // Wait for intersections of the committed layers before replacing subscriptions.
  if (screenVisible && cards.some(card => card.visible === undefined)) return;

  if (visibilityActive && layout) {
    const intersecting = new Set<string>();
    for (const card of cards) if (card.visible) intersecting.add(card.id);
    const message = panelVisibility(layout, screenVisible, intersecting, view, pages[0], pages[1]);
    const previous = lastVisibility;
    if (previous?.version !== message.version || previous.visible !== message.visible
      || previous.cards.length !== message.cards.length || previous.cards.some((id, index) => id !== message.cards[index])) {
      if (post(message)) {
        const reported = new Set(message.cards);
        const visible = pages.flatMap(id => cardsForView(layout, view, id)).filter(card => reported.has(card.id));
        const discordCards = new Set(visible.filter(usesDiscord).map(card => card.id));
        const changed = discordCards.size !== visibleDiscordCards.size
          || [...discordCards].some(id => !visibleDiscordCards.has(id));
        visibleDiscordCards = discordCards;
        lastVisibility = message;
        const media = visible.some(usesMedia) ? snapshot.media : null;
        if ((changed && snapshot.discord) || media !== snapshot.media) {
          snapshot = { ...snapshot, media, discord:changed ? null : snapshot.discord };
          notify();
        }
      }
    }
  }
}

function queueVisibility() {
  if (!visibilityFrame) visibilityFrame = requestAnimationFrame(() => {
    visibilityFrame = 0;
    syncVisibility();
  });
}

const cardIntersections = new IntersectionObserver(entries => {
  for (const entry of entries) {
    const card = cardViews.get(entry.target);
    if (!card) continue;
    card.visible = entry.isIntersecting && entry.intersectionRatio > 0;
  }
  syncVisibility();
}, { threshold: [0, Number.EPSILON] });

function refreshIntersections() {
  cardIntersections.takeRecords();
  for (const [element, card] of cardViews) {
    card.visible = undefined;
    cardIntersections.unobserve(element);
    cardIntersections.observe(element);
  }
  queueVisibility();
}

const observeMetric: ObserveMetric = (element, id) => {
  const pageId = element.closest<HTMLElement>('[data-page-id]')?.dataset.pageId;
  if (!pageId) return () => {};
  cardViews.set(element, { id, orientation: snapshot.view, pageId });
  cardIntersections.observe(element);
  return () => {
    cardIntersections.unobserve(element);
    cardViews.delete(element);
    queueVisibility();
  };
};

document.addEventListener('visibilitychange', () => {
  syncRotation();
  if (document.visibilityState === 'visible') {
    lastVisibility = undefined;
    refreshIntersections();
  } else syncVisibility();
});

landscapeQuery.addEventListener('change', event => {
  const view = event.matches ? 'landscape' : 'portrait';
  const { layout } = snapshot;
  const feedback = layout ? keepCommandFeedback(cardsForView(layout, snapshot.view, pageIds[snapshot.view]), cardsForView(layout, view, pageIds[view])) : {};
  snapshot = { ...snapshot, view, ...feedback, discord: null };
  syncRotation();
  notify();
});

function applyPublication(layout: Layout) {
  const sameVersion = snapshot.layout?.version === layout.version;
  const previous = snapshot.layout ? cardsForView(snapshot.layout, snapshot.view, pageIds[snapshot.view]) : [];
  const live = isLive(layout.version);
  if (live !== isLive(snapshot.layout?.version ?? 0)) {
    rotation.update(snapshot.layout?.dashboards[snapshot.view], pageIds[snapshot.view], false, snapshot.view);
    rotation = live ? makeRotation() : publishedRotation;
    ({ pageIds, remember, reconcile } = live ? panelPageSelection(memoryOnly) : publishedPages);
  }
  if (live && layout.livePage && (layout.livePage !== snapshot.layout?.livePage || layout.liveSelection !== snapshot.layout?.liveSelection)) {
    const id = layout.livePage;
    for (const view of ['portrait', 'landscape'] as const) {
      if (layout.dashboards[view].pages.some(p => p.id === id)) remember(view, id);
    }
  }
  rotation.reconcilePinnedPages(layout.dashboards);
  reconcile(layout);
  const feedback = keepCommandFeedback(previous, cardsForView(layout, snapshot.view, pageIds[snapshot.view]), !sameVersion);
  const media = sameVersion ? snapshot.media : null;
  snapshot = { ...snapshot, layout, metrics: sameVersion ? snapshot.metrics : null, media,
    discord: sameVersion ? snapshot.discord : null, ...feedback };
  visibilityActive = true;
  syncRotation();
  if (!sameVersion) {
    lastVisibility = undefined;
    visibleDiscordCards.clear();
  }
  queueVisibility();
  notify();
}

window.addEventListener('message', event => {
  const update = parsePanelUpdate(event.data);
  if (!update) return;
  if (update.type === 'ack') {
    commands.acknowledge(update.id, update.ok);
    return;
  }
  if (update.type === 'openPage') {
    const orientation = landscapeQuery.matches ? 'landscape' : 'portrait';
    if (rotationActive() && snapshot.layout?.version === update.version
      && snapshot.view === update.orientation && orientation === update.orientation) selectPage(update.pageId);
    return;
  }
  if (update.type === 'foreground') {
    visibilityActive = true;
    syncRotation();
    lastVisibility = undefined;
    queueVisibility();
    return;
  }
  if (update.type === 'screen') snapshot = { ...snapshot, screen: update.screen };
  if (update.type === 'target') {
    const discarded = publication.target(update.version, update.returning);
    if (discarded !== undefined) post({ type:'discard', version:discarded });
    return;
  }
  if (update.type === 'layout') {
    if (readOnly) applyPublication(firstPageOnly(update.layout));
    else publication.receive(update.layout);
    return;
  }
  if (update.type === 'metrics' && (update.version === undefined || update.version === snapshot.layout?.version))
    snapshot = { ...snapshot, metrics: update.metrics };
  if (update.type === 'media' && (update.version === undefined || update.version === snapshot.layout?.version)) {
    snapshot = { ...snapshot, media: update.media };
    queueVisibility();
  }
  if (update.type === 'discord' && rotationActive() && snapshot.layout?.version === update.version) {
    const visible = readOnly ? hasDiscordCards(snapshot.layout, snapshot.view) : visibleDiscordCards.size > 0;
    if (visible) snapshot = { ...snapshot, discord: update.discord };
  }
  if (update.type === 'offline') {
    visibilityActive = false;
    publication.disconnect();
    syncRotation();
    lastVisibility = undefined;
    commands.reset();
    visibleDiscordCards.clear();
    snapshot = { ...snapshot, metrics: null, media: null, discord: null, errors: new Map(), pending: new Set() };
    syncVisibility();
  }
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
  const feedback = keepCommandFeedback(previous, cardsForView(layout, view, id));
  remember(view, id);
  snapshot = { ...snapshot, ...feedback, transitionDirection: source === 'rotation' ? 'next' : undefined };
  syncRotation();
  if (source === 'manual') rotation.manualNavigation();
  notify();
}

function reportTransition(transition: PageTransition | null) {
  pageTransition = transition;
  if (!transition) publication.settle();
  rotation.setTransitioning(transition !== null);
  refreshIntersections();
}

function reportWorkArea({ width, height }: ScreenSize) {
  if (width > 0 && height > 0) post({
    type: 'workArea', orientation: snapshot.view,
    viewportWidth: window.innerWidth, viewportHeight: window.innerHeight,
    width, height,
  });
}

function Panel() {
  const { layout, view, metrics, media, discord, errors, pending, transitionDirection, screen } = useSyncExternalStore(subscribe, () => snapshot);
  const controls = window.PhoneBoard ? { send, errors } : undefined;
  const dashboard = layout?.dashboards[view];
  const pinned = rotation.isPinned();
  const pageId = pageIds[view];
  useLayoutEffect(refreshIntersections, [layout?.version, view, pageId]);
  if (readOnly && layout && dashboard) {
    const page = dashboard.pages[0];
    return <main className="panel-screen read-only" data-version={layout.version}>
      <div role="status">Доступна только первая страница. Обновите Android System WebView.</div>
      <Dashboard cards={page.cards} pageName={page.name} appearance={page.appearance} landscape={view === 'landscape'}
        canvas={page.canvas} responsiveOrder={page.responsiveOrder} workspace={dashboard.workspace}
        safeInsets={screen?.orientation === view ? screen.safeInsets : undefined}
        monitoring={layout.monitoring} metrics={metrics} media={media} discord={discord} />
    </main>;
  }
  return <main className="panel-screen">
    {layout && isLive(layout.version) && <button className="live-badge" aria-label="Завершить Live Preview"
      style={{ top: (screen?.safeInsets.top ?? 0) + 8, right: (screen?.safeInsets.right ?? 0) + 8 }}
      onClick={() => post({ type:'endPreview', version:layout.version })}>● LIVE ×</button>}
    {layout && dashboard && <PagedDashboard key={view + isLive(layout.version)} pages={dashboard.pages} pageId={pageForView(layout, view, pageId).id}
      onPageSelect={id => selectPage(id)} pinned={pinned} navigation={dashboard.navigation} transition={dashboard.transition}
      remainingRotationMs={dashboard.rotation?.enabled ? rotation.remainingMs : undefined}
      transitionDirection={transitionDirection} onTransitionChange={reportTransition}
      onTogglePin={togglePin} showPinControl={dashboard.rotation?.enabled || pinned} landscape={view === 'landscape'}
      workspace={dashboard.workspace} safeInsets={screen?.orientation === view ? screen.safeInsets : undefined}
      monitoring={layout.monitoring} metrics={metrics} media={media}
      discord={discord} discordPending={pending} sendDiscord={window.PhoneBoard ? sendDiscord : undefined}
      mediaControls={controls} observeMetric={observeMetric} onWorkAreaChange={reportWorkArea} />}
  </main>;
}

createRoot(document.getElementById('root')!).render(<Panel />);
