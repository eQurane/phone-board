import { useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { Dashboard, type ObserveMetric } from './dashboard';
import { isDiscordMetric, type DiscordPanelCommand, type DiscordPanelState } from './discord';
import type { ObserveSpectrum } from './media-cards';
import { mediaCommands, type CommandError } from './media-commands';
import {
  cardsForView, isMediaMetric, panelVisibility, parsePanelUpdate,
  type Card, type Layout, type MediaCommand, type MediaState, type Metrics, type PanelRequest, type ViewOrientation,
} from './model';
import './panel.css';

declare global {
  interface Window { PhoneBox?: { postMessage(message: string): void } }
}

const landscapeQuery = window.matchMedia('(orientation: landscape)');
let snapshot: {
  discord: DiscordPanelState | null;
  pending: ReadonlySet<string>;
  layout: Layout | null; view: ViewOrientation; metrics: Metrics | null; media: MediaState | null; errors: ReadonlyMap<string, CommandError>;
} = {
  layout: null, view: landscapeQuery.matches ? 'landscape' : 'portrait', metrics: null, media: null, discord: null, errors: new Map(), pending: new Set(),
};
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
  const { layout, view, media } = snapshot;
  if (media && layout && cardsForView(layout, view).some(card => card.id === cardId && isMediaMetric(card.metric))) {
    commands.send(cardId, layout.version, command);
  }
}

function sendDiscord(cardId: string, command: DiscordPanelCommand) {
  const { layout, view, discord } = snapshot;
  if (visibilityActive && layout && !snapshot.pending.has(cardId) && discord?.status === 'connected' && discord.revision === command.revision
    && cardsForView(layout, view).some(card => card.id === cardId && isDiscordMetric(card.metric))) {
    const errors = new Map(snapshot.errors);
    errors.delete(cardId);
    snapshot = { ...snapshot, pending: new Set(snapshot.pending).add(cardId), errors };
    notify();
    commands.send(cardId, layout.version, command);
  }
}

function keepMediaFeedback(before: Card[], after: Card[]) {
  const errors = new Map(snapshot.errors);
  for (const card of before) {
    if ((!isMediaMetric(card.metric) && !isDiscordMetric(card.metric))
      || after.some(next => next.id === card.id && next.metric === card.metric && next.parts?.join() === card.parts?.join())) continue;
    commands.cancel(card.id);
    errors.delete(card.id);
  }
  return errors;
}

const metricViews = new Map<Element, { id: string; orientation: ViewOrientation; visible: boolean }>();
let visibilityActive = false;
let lastVisibility: ReturnType<typeof panelVisibility> | undefined;

function syncVisibility(force = false) {
  if (!visibilityActive || !snapshot.layout) return;
  const intersecting = new Set<string>();
  for (const view of metricViews.values()) {
    if (view.orientation === snapshot.view && view.visible) intersecting.add(view.id);
  }
  const message = panelVisibility(snapshot.layout, document.visibilityState === 'visible', intersecting, snapshot.view);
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

const spectrumViews = new Map<Element, { orientation: ViewOrientation; visible: boolean; draw: (bins: number[]) => void }>();
let spectrumRequested = false;

function syncSpectrum() {
  const { layout, view, media } = snapshot;
  const available = media && layout && cardsForView(layout, view).some(card => card.metric === 'media.spectrum');
  const visible = !!available && document.visibilityState === 'visible'
    && [...spectrumViews.values()].some(view => view.orientation === snapshot.view && view.visible);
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
  spectrumViews.set(element, { orientation: snapshot.view, visible: false, draw });
  intersections.observe(element);
  return () => {
    intersections.unobserve(element);
    spectrumViews.delete(element);
    syncSpectrum();
  };
};

document.addEventListener('visibilitychange', () => {
  syncVisibility(document.visibilityState === 'visible');
  syncSpectrum();
});

landscapeQuery.addEventListener('change', event => {
  const view = event.matches ? 'landscape' : 'portrait';
  const { layout } = snapshot;
  const errors = layout ? keepMediaFeedback(cardsForView(layout, snapshot.view), cardsForView(layout, view)) : snapshot.errors;
  snapshot = { ...snapshot, view, errors, discord: null, pending: new Set() };
  syncVisibility(true);
  syncSpectrum();
  notify();
});

window.addEventListener('message', event => {
  const update = parsePanelUpdate(event.data);
  if (!update) return;
  if (update.type === 'spectrum') {
    if (spectrumRequested) for (const view of spectrumViews.values()) {
      if (view.orientation === snapshot.view && view.visible) view.draw(update.bins);
    }
    return;
  }
  if (update.type === 'ack') {
    commands.acknowledge(update.id, update.ok);
    return;
  }
  if (update.type === 'foreground') {
    visibilityActive = true;
    syncVisibility(true);
    spectrumRequested = false;
    syncSpectrum();
    return;
  }
  if (update.type === 'layout') {
    const sameVersion = snapshot.layout?.version === update.layout.version;
    const previous = snapshot.layout ? cardsForView(snapshot.layout, snapshot.view) : [];
    const errors = keepMediaFeedback(previous, cardsForView(update.layout, snapshot.view));
    const hasMedia = (card: Card) => isMediaMetric(card.metric);
    const media = update.layout.cards.some(hasMedia) || update.layout.landscape?.some(hasMedia) ? snapshot.media : null;
    snapshot = { ...snapshot, layout: update.layout, metrics: sameVersion ? snapshot.metrics : null, media, errors,
      discord: sameVersion ? snapshot.discord : null, pending: sameVersion ? snapshot.pending : new Set() };
    visibilityActive = true;
    syncVisibility(!sameVersion);
  }
  if (update.type === 'metrics') snapshot = { ...snapshot, metrics: update.metrics };
  if (update.type === 'media') snapshot = { ...snapshot, media: update.media };
  if (update.type === 'discord' && visibilityActive && snapshot.layout?.version === update.version) {
    snapshot = { ...snapshot, discord: update.discord };
  }
  if (update.type === 'offline') {
    visibilityActive = false;
    lastVisibility = undefined;
    commands.reset();
    snapshot = { ...snapshot, metrics: null, media: null, discord: null, errors: new Map(), pending: new Set() };
  }
  syncSpectrum();
  notify();
});

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function Panel() {
  const { layout, view, metrics, media, discord, errors, pending } = useSyncExternalStore(subscribe, () => snapshot);
  const controls = window.PhoneBox ? { send, observeSpectrum, errors } : undefined;
  return <main className="panel-screen">
    {layout && <Dashboard key={view} cards={cardsForView(layout, view)} landscape={view === 'landscape'}
      monitoring={layout.monitoring} metrics={metrics} media={media}
      discord={discord} discordPending={pending} sendDiscord={window.PhoneBox ? sendDiscord : undefined}
      mediaControls={controls} observeMetric={observeMetric} />}
  </main>;
}

createRoot(document.getElementById('root')!).render(<Panel />);
