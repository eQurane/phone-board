import {
  defaultPageAppearance, defaultWorkspace, isDashboardWorkspace, isPageAppearance, type DashboardWorkspace, type PageAppearance,
} from './page-appearance.ts';
import { defaultPageCanvas, isPageCanvas, type PageCanvas } from './page-canvas.ts';
import { isNavigationButton, navigationMetric, sameNavigationButton, type NavigationButton } from './navigation-cards.ts';
import { isPanelScreen, type PanelScreen } from './panel-screen.ts';
import { cardsInResponsiveOrder, isResponsiveOrder } from './responsive-layout.ts';
import {
  defaultDashboardNavigation, isDashboardNavigation, sameDashboardNavigation, type DashboardNavigation,
} from './navigation-settings.ts';
import { defaultDashboardTransition, isDashboardTransition, type DashboardTransition } from './transition-settings.ts';
import { isDiscordMetric, isDiscordPanelState, validDiscordParts, type DiscordPanelCommand, type DiscordPanelState, type DiscordPart } from './discord.ts';

import { audioLayer, playerLayer, validWidget, type Widget, type Overrides } from './widgets.ts';

export type Metric = string;
export const watchedProcessMetric = 'process.watch';
export const mediaMetrics = ['media.player', 'media.mixer'] as const;
export type MediaMetric = typeof mediaMetrics[number];

export type Rect = { x: number; y: number; w: number; h: number };
export type Card = {
  widget?: Widget;
  overrides?: Overrides;
  id: string;
  label: string;
  metric: Metric;
  color: string;
  bar: boolean;
  process?: string;
  parts?: DiscordPart[];
  chart?: boolean;
  rect?: Rect;
  navigation?: NavigationButton;
};

export const orientations = {
  auto: 'Авто (как в системе)',
  portrait: 'Вертикально',
  landscape: 'Горизонтально',
  reversePortrait: 'Вертикально (180°)',
  reverseLandscape: 'Горизонтально (обратно)',
};
export type Orientation = keyof typeof orientations;
export type ViewOrientation = 'portrait' | 'landscape';
export const monitoringProfiles = ['eco', 'standard', 'fast', 'custom'] as const;
export const hiddenPolicies = ['hybrid', 'pause', 'continue'] as const;
export const monitoringModes = ['always', 'visible', 'off'] as const;
export type MonitoringRule = { mode: typeof monitoringModes[number]; intervalMs?: number };
export type Monitoring = {
  profile: typeof monitoringProfiles[number];
  minutes: number;
  hidden: typeof hiddenPolicies[number];
  disconnected: boolean;
  rules: Record<Metric, MonitoringRule>;
};
export const defaultMonitoring: Monitoring = {
  profile: 'standard', minutes: 15, hidden: 'hybrid', disconnected: false, rules: {},
};

export type PageRotation = { included: boolean; durationSeconds: number };
export type DashboardRotation = { enabled: boolean; interactionPauseSeconds?: number };
export const defaultPageRotation: Readonly<PageRotation> = { included: true, durationSeconds: 15 };
export const defaultDashboardRotation = { enabled: false, interactionPauseSeconds: 60 } as const;
export const pageDurationLimits = { min: 1, max: 3600 } as const;
export const interactionPauseLimits = { min: 0, max: 3600 } as const;

export type Page = {
  id: string;
  name: string;
  cards: Card[];
  canvas?: PageCanvas;
  appearance?: PageAppearance;
  responsiveOrder?: string[];
  rotation?: PageRotation;
};
export type Dashboard = {
  pages: Page[];
  workspace?: DashboardWorkspace;
  rotation?: DashboardRotation;
  navigation?: DashboardNavigation;
  transition?: DashboardTransition;
};
type OrientedDashboards = { dashboards: Record<ViewOrientation, Dashboard> };
export type Layout = OrientedDashboards & { version: number; livePage?: string; liveSelection?: number; orientation?: Orientation; monitoring?: Monitoring };
export type MetricDescriptor = {
  id: Metric; label: string; group: string; color: string; bar: boolean;
  quickAdd?: boolean;
  intervals?: [number, number, number]; chartable?: boolean;
};
export type SeriesPoint = [number, number | null];
export type MetricReading = {
  value: number | string | null;
  unit: string;
  detail?: string;
  percent?: number;
  rows?: { label: string; value: string }[];
  series?: SeriesPoint[];
};
export type Metrics = {
  cpu: number;
  ram: number;
  usedMiB: number;
  totalMiB: number;
  values?: Record<string, MetricReading>;
};
export type MediaPlayer = {
  playbackKnown?: boolean;
  cover?: string | null;
  id: string;
  title: string;
  artist: string;
  playing: boolean;
  positionMs: number;
  durationMs: number;
  controls: string[];
};
export type MixerChannel = { id: string; label: string; volume: number; muted: boolean; ambiguous?:boolean };
export type MediaState = { player: MediaPlayer | null; mixer: { master: MixerChannel; apps: MixerChannel[] } | null };
export type MediaAction = 'play' | 'pause' | 'previous' | 'next' | 'seek' | 'volume' | 'mute';
export type MediaCommand = { action: MediaAction | 'lockComputer' | 'volumeUp' | 'volumeDown' | 'unmute'; target: string; value?: number; button?: string };
export type PanelRequest =
  | { type: 'endPreview'; version: number }
  | { type: 'discard'; version: number }
  | ({ type: 'discordCommand'; id: number; version: number; card: string } & DiscordPanelCommand)
  | ({ type: 'command'; id: number; version: number; card:string } & MediaCommand)
  | { type: 'workArea'; orientation: ViewOrientation; viewportWidth: number; viewportHeight: number; width: number; height: number }
  | { type: 'visibility'; version: number; visible: boolean; cards: string[] };

export type Pending = { code: string; name: string };
export type UsbDevice = { serial: string; transport: string };
export type PhoneStatus = {pinned:boolean; home:boolean; power:boolean|null; screensaver:boolean; charging:boolean};
export type AgentState = {
  layout: Layout;
  metrics: Metrics | null;
  media?: MediaState | null;
  discord?: DiscordPanelState;
  adb: string;
  behavior?: {pin:boolean; home:boolean; power:boolean; available:boolean; review:boolean; error:string|null;
    actual: PhoneStatus | null; previous: {label:string; actual:PhoneStatus}[]};
  editorSettings?: {showGrid:boolean; snap:boolean};
  panelSettings?: {revision: number; applied: boolean; error: string | null; publishedRotation: Orientation | null; values: {
    orientation: Orientation; fullscreen: boolean; keepOn: boolean; releaseSeconds: number;
    brightness: number | null; dim: boolean; dimMinutes: number; dimLevel: number; oled: boolean;
  }};
  windows?: { autostart: boolean; openEditor: boolean; sleepOnLock: boolean; wakeOnUnlock: boolean };
  usbSettings?: { autoOpen: boolean; wake: boolean };
  usb?: { missing: boolean; device: UsbDevice | null };
  paired: boolean;
  connected: boolean;
  pending: Pending | null;
  migrationNotice?: boolean;
  upgradeRequired?: boolean;
  delivery?: {
    applied: number | null; saved: number | null; confirmed: boolean; ready: boolean;
    progress: { files: number; totalFiles: number; bytes: number; totalBytes: number } | null;
    error: 'space' | 'storage' | 'checksum' | 'resource' | 'incompatible' | 'network' | null;
    retry: number;
  };
  catalog?: MetricDescriptor[];
  panelProtocol?: number | null;
  panelMinutes?: number;
  panelSession?: number | null;
  live?: { supported: boolean; run: number | null; applying: boolean; returning: boolean; failed: boolean };
  panelVisible?: boolean | null;
  panelPages?: Record<ViewOrientation, string[]> | null;
  screen?: PanelScreen | null;
};

export type PanelUpdate =
  | { type: 'discord'; version: number; discord: DiscordPanelState }
  | { type: 'layout'; layout: Layout }
  | { type: 'screen'; screen: PanelScreen }
  | { type: 'target'; version: number; returning?: boolean }
  | { type: 'metrics'; metrics: Metrics; version?: number }
  | { type: 'media'; media: MediaState; version?: number }
  | { type: 'ack'; id: number; ok: boolean }
  | { type: 'openPage'; version: number; orientation: ViewOrientation; pageId: string }
  | { type: 'offline' }
  | { type: 'foreground' };

export const cardLimit = 12;
export const pageLimit = 32;
export const panelProtocol = 10;

export function usesDiscord(card: Card) {
  return isDiscordMetric(card.metric) || !!card.widget?.layers.some(l =>
    l.action === 'discordMute' || l.action === 'discordDeaf' || l.action === 'disconnect');
}

export function hasDiscordCards(layout: OrientedDashboards, view?: ViewOrientation): boolean {
  const orientations = view ? [view] : views;
  return orientations.some(orientation => layout.dashboards[orientation].pages.some(page =>
    page.cards.some(usesDiscord)));
}
const views = ['portrait', 'landscape'] as const;

export const legacyCatalog: MetricDescriptor[] = [
  { id: 'cpu', label: 'Процессор', group: 'CPU', color: '#70e3ba', bar: true },
  { id: 'ram', label: 'Оперативная память', group: 'RAM', color: '#a9a3fa', bar: true },
];

export function isMediaMetric(metric: Metric): metric is MediaMetric {
  return mediaMetrics.some(item => item === metric);
}

export function usesMedia(card:Card) {
  return isMediaMetric(card.metric) || !!card.widget?.layers.some(l => playerLayer(l) || audioLayer(l));
}

export function isMonitoredMetric(metric: Metric): boolean {
  return !isMediaMetric(metric) && !isDiscordMetric(metric) && metric !== navigationMetric;
}

export function initialView(orientation?: Orientation): ViewOrientation {
  return orientation === 'landscape' || orientation === 'reverseLandscape' ? 'landscape' : 'portrait';
}

export function pageForView(layout: OrientedDashboards, view: ViewOrientation, pageId?: string): Page {
  const { pages } = layout.dashboards[view];
  return pages.find(page => page.id === pageId) ?? pages[0];
}

export function cardsForView(layout: OrientedDashboards, view: ViewOrientation, pageId?: string): Card[] {
  return pageForView(layout, view, pageId).cards;
}

export const colors = ['#70e3ba', '#78cffe', '#a9a3fa', '#f0a4cd', '#ffb888', '#e6d187'];
const numberFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });

export function formatMetricNumber(value: number): string {
  return numberFormat.format(value);
}

export function formatMediaTime(milliseconds: number): string {
  const seconds = Math.floor(milliseconds / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds % 3600 / 60);
  const tail = String(seconds % 60).padStart(2, '0');
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${tail}` : `${minutes}:${tail}`;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[\da-f]{6}$/i.test(value);
}

function isMetric(value: unknown): value is Metric {
  return typeof value === 'string' && /^[a-z][a-z0-9_.]{0,47}$/.test(value);
}

export function minimumInterval(metric: Metric): number {
  return metric.startsWith('process.') || metric.startsWith('processes.') ? 1000 : 500;
}

export function isMonitoringInterval(metric: Metric, value: unknown): value is number {
  return typeof value === 'number' && value >= minimumInterval(metric) && value <= 60000 && value % 500 === 0;
}

export function monitoringRule(monitoring: Monitoring, metric: Metric): MonitoringRule {
  return Object.hasOwn(monitoring.rules, metric) ? monitoring.rules[metric] : { mode: 'visible' };
}

export function monitoringInterval(monitoring: Monitoring, metric: MetricDescriptor): number {
  const intervals = metric.intervals ?? [0, 0, 0];
  if (monitoring.profile === 'custom') return monitoringRule(monitoring, metric.id).intervalMs ?? intervals[1];
  return intervals[monitoringProfiles.indexOf(monitoring.profile)];
}

export function normalizeMonitoring(monitoring?: Monitoring): Monitoring | undefined {
  if (!monitoring) return;
  const rules = Object.fromEntries(Object.entries(monitoring.rules).filter(([, rule]) =>
    rule.mode !== 'visible' || rule.intervalMs !== undefined));
  if (monitoring.profile === 'standard' && monitoring.minutes === 15 && monitoring.hidden === 'hybrid'
    && !monitoring.disconnected && !Object.keys(rules).length) return;
  return { ...monitoring, rules };
}

function isOneOf<T extends string>(value: unknown, options: readonly T[]): value is T {
  return typeof value === 'string' && options.some(option => option === value);
}

function isMonitoring(value: unknown): value is Monitoring {
  return isObject(value) && isOneOf(value.profile, monitoringProfiles) && isOneOf(value.hidden, hiddenPolicies)
    && typeof value.minutes === 'number' && Number.isInteger(value.minutes) && value.minutes >= 1 && value.minutes <= 60
    && typeof value.disconnected === 'boolean' && isObject(value.rules)
    && Object.entries(value.rules).every(([id, rule]) => isMetric(id) && isMonitoredMetric(id) && isObject(rule)
      && isOneOf(rule.mode, monitoringModes) && (rule.intervalMs === undefined || isMonitoringInterval(id, rule.intervalMs)));
}

export function isProcessName(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value === value.trim() && [...value].length <= 80
    && !/[\p{Cc}<>:"/\\|?*]/u.test(value);
}

export function isPageDuration(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value)
    && value >= pageDurationLimits.min && value <= pageDurationLimits.max;
}

function isPageRotation(value: unknown): value is PageRotation {
  return isObject(value) && typeof value.included === 'boolean' && isPageDuration(value.durationSeconds)
    && Object.keys(value).length === 2;
}

function isDashboardRotation(value: unknown): value is DashboardRotation {
  return isObject(value) && typeof value.enabled === 'boolean'
    && Object.keys(value).length === (value.interactionPauseSeconds === undefined ? 1 : 2)
    && (value.interactionPauseSeconds === undefined || isInteractionPause(value.interactionPauseSeconds));
}

export function isInteractionPause(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value)
    && value >= interactionPauseLimits.min && value <= interactionPauseLimits.max;
}

export function isLayout(value: unknown): value is Layout {
  if (!isObject(value) || !validLayoutSettings(value) || !isObject(value.dashboards)
    || 'cards' in value || 'landscape' in value || Object.keys(value.dashboards).length !== views.length) return false;
  const cardIds = new Set<string>();
  const pageIds = new Set<string>();
  return views.every(view => {
    const dashboard = (value.dashboards as Record<string, unknown>)[view];
    if (!isObject(dashboard) || !Array.isArray(dashboard.pages)
      || (dashboard.workspace !== undefined && !isDashboardWorkspace(dashboard.workspace))
      || (dashboard.rotation !== undefined && !isDashboardRotation(dashboard.rotation))
      || (dashboard.navigation !== undefined && !isDashboardNavigation(dashboard.navigation))
      || (dashboard.transition !== undefined && !isDashboardTransition(dashboard.transition))
      || dashboard.pages.length === 0 || dashboard.pages.length > pageLimit) return false;
    const dashboardPageIds = new Set<string>();
    for (const page of dashboard.pages) {
      if (!isObject(page) || !isId(page.id) || pageIds.has(page.id)) return false;
      pageIds.add(page.id);
      dashboardPageIds.add(page.id);
    }
    return dashboard.pages.every(page => isPageName(page.name)
      && (page.rotation === undefined || isPageRotation(page.rotation))
      && (page.canvas === undefined || isPageCanvas(page.canvas))
      && (page.appearance === undefined || isPageAppearance(page.appearance))
      && isCardList(page.cards, cardIds, dashboardPageIds, page.canvas !== undefined)
      && (page.responsiveOrder === undefined || isResponsiveOrder(page.responsiveOrder, page.cards)));
  });
}

function validLayoutSettings(value: Record<string, unknown>): boolean {
  return Number.isSafeInteger(value.version) && Number(value.version) > 0
    && (value.orientation === undefined || (typeof value.orientation === 'string'
      && Object.hasOwn(orientations, value.orientation)))
    && (value.monitoring === undefined || isMonitoring(value.monitoring));
}

export function isId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9-]{1,47}$/i.test(value);
}

function isLabel(value: unknown, limit: number): value is string {
  return typeof value === 'string' && !!value.trim() && [...value].length <= limit && !/[\p{Cc}]/u.test(value);
}

export function isPageName(value: unknown): value is string {
  return isLabel(value, 64);
}

function readLayout(value: unknown): Layout | null {
  if (isLayout(value)) return value;
  if (!isObject(value) || 'dashboards' in value || !validLayoutSettings(value)) return null;
  const ids = new Set<string>();
  if (!isCardList(value.cards, ids) || !value.cards.length
    || (value.landscape !== undefined && (!isCardList(value.landscape, ids) || !value.landscape.length))) return null;
  const { cards, landscape, version, orientation, monitoring } = value;
  const wideCards = landscape ?? cards;
  return {
    version: version as number,
    dashboards: {
      portrait: { pages: [{ id: 'portrait', name: 'Обзор', cards }] },
      landscape: { pages: [{ id: 'landscape', name: 'Обзор', cards: wideCards }] },
    },
    ...(orientation !== undefined && { orientation: orientation as Orientation }),
    ...(monitoring !== undefined && { monitoring: monitoring as Monitoring }),
  };
}

function isRect(value: unknown, minimum: number): value is Rect {
  if (!isObject(value) || Object.keys(value).length !== 4) return false;
  const { x, y, w, h } = value;
  return inRange(x, 1000) && inRange(y, 1000) && inRange(w, 1000) && inRange(h, 1000)
    && [x, y, w, h].every(Number.isInteger) && w >= minimum && h >= minimum && x + w <= 1000 && y + h <= 1000;
}

function isCardList(cards: unknown, ids: Set<string>, pageIds?: ReadonlySet<string>, hasCanvas = false): cards is Card[] {
  if (!Array.isArray(cards) || cards.length > cardLimit) return false;
  const positioned = isObject(cards[0]) && cards[0].rect !== undefined;
  for (const card of cards) {
    if (!isObject(card) || !isId(card.id) || ids.has(card.id)) return false;
    if (!isLabel(card.label, 32)) return false;
    if (!isMetric(card.metric) || !isColor(card.color) || typeof card.bar !== 'boolean') return false;
    if (card.metric === 'widget' ? card.bar || card.chart || !validWidget(card.widget, card.overrides,pageIds)
      : card.widget !== undefined || card.overrides !== undefined) return false;
    if (card.metric.startsWith('media.') && !isMediaMetric(card.metric)) return false;
    if (card.metric.startsWith('discord.') && !isDiscordMetric(card.metric)) return false;
    if (card.parts !== undefined && (card.metric !== 'discord.voice' || !validDiscordParts(card.parts))) return false;
    if (card.chart !== undefined && (typeof card.chart !== 'boolean' || (card.chart && !isMonitoredMetric(card.metric)))) return false;
    if (card.metric === navigationMetric) {
      if (!pageIds || card.bar || !isNavigationButton(card.navigation, pageIds)) return false;
    } else if (card.navigation !== undefined) return false;
    if (card.metric === watchedProcessMetric ? !isProcessName(card.process) : card.process !== undefined) return false;
    if (positioned ? !isRect(card.rect, hasCanvas ? 1 : 150) : card.rect !== undefined) return false;
    ids.add(card.id);
  }
  return true;
}

function inRange(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max;
}

function isReading(value: unknown): value is MetricReading {
  return isObject(value)
    && (value.value === null || typeof value.value === 'string' || Number.isFinite(value.value))
    && typeof value.unit === 'string'
    && (value.detail === undefined || typeof value.detail === 'string')
    && (value.percent === undefined || Number.isFinite(value.percent))
    && (value.series === undefined || (Array.isArray(value.series) && value.series.every((point, index, series) =>
      Array.isArray(point) && point.length === 2 && inRange(point[0], 1000)
      && (index === 0 || point[0] >= series[index - 1][0]) && (point[1] === null || Number.isFinite(point[1])))))
    && (value.rows === undefined || (Array.isArray(value.rows) && value.rows.every(row =>
      isObject(row) && typeof row.label === 'string' && typeof row.value === 'string')));
}

export function isMetrics(value: unknown): value is Metrics {
  return isObject(value) && inRange(value.cpu, 100) && inRange(value.ram, 100)
    && inRange(value.totalMiB, Number.MAX_SAFE_INTEGER) && inRange(value.usedMiB, value.totalMiB)
    && (value.values === undefined || (isObject(value.values) && Object.values(value.values).every(isReading)));
}

function isMixerChannel(value: unknown): value is MixerChannel {
  return isObject(value) && typeof value.id === 'string' && value.id.length > 0
    && typeof value.label === 'string' && Number.isInteger(value.volume) && inRange(value.volume, 100)
    && typeof value.muted === 'boolean';
}

function isMediaState(value: unknown): value is MediaState {
  if (!isObject(value)) return false;
  const { player, mixer } = value;
  return (player === null || (isObject(player) && typeof player.id === 'string' && player.id.length > 0
      && typeof player.title === 'string' && typeof player.artist === 'string' && typeof player.playing === 'boolean'
      && Number.isSafeInteger(player.positionMs) && inRange(player.positionMs, Number.MAX_SAFE_INTEGER)
      && Number.isSafeInteger(player.durationMs) && inRange(player.durationMs, Number.MAX_SAFE_INTEGER)
      && Array.isArray(player.controls) && player.controls.every(control => typeof control === 'string')))
    && (mixer === null || (isObject(mixer) && isMixerChannel(mixer.master)
      && Array.isArray(mixer.apps) && mixer.apps.every(isMixerChannel)));
}

function isCatalog(value: unknown): value is MetricDescriptor[] {
  if (!Array.isArray(value)) return false;
  const ids = new Set<string>();
  for (const item of value) {
    if (!isObject(item) || !isMetric(item.id) || item.id === navigationMetric || ids.has(item.id) || typeof item.label !== 'string'
      || !item.label.trim() || typeof item.group !== 'string' || !item.group.trim()
      || !isColor(item.color) || typeof item.bar !== 'boolean'
      || (item.quickAdd !== undefined && typeof item.quickAdd !== 'boolean')
      || (item.chartable !== undefined && typeof item.chartable !== 'boolean')
      || (item.intervals !== undefined && (!Array.isArray(item.intervals) || item.intervals.length !== 3
        || !item.intervals.every(interval => typeof interval === 'number' && Number.isSafeInteger(interval) && interval >= 0)))) return false;
    ids.add(item.id);
  }
  return true;
}

export function isAgentState(value: unknown): value is AgentState {
  return isObject(value) && isLayout(value.layout) && (value.metrics === null || isMetrics(value.metrics))
    && (value.media == null || isMediaState(value.media))
    && (value.discord === undefined || isDiscordPanelState(value.discord))
    && typeof value.adb === 'string' && typeof value.paired === 'boolean' && typeof value.connected === 'boolean'
    && (value.windows === undefined || (isObject(value.windows)
      && typeof value.windows.autostart === 'boolean' && typeof value.windows.openEditor === 'boolean'
      && typeof value.windows.sleepOnLock === 'boolean' && typeof value.windows.wakeOnUnlock === 'boolean'))
    && (value.usbSettings === undefined || (isObject(value.usbSettings)
      && typeof value.usbSettings.autoOpen === 'boolean' && typeof value.usbSettings.wake === 'boolean'))
    && (value.usb === undefined || (isObject(value.usb) && typeof value.usb.missing === 'boolean'
      && (value.usb.device === null || (isObject(value.usb.device)
        && typeof value.usb.device.serial === 'string' && typeof value.usb.device.transport === 'string'))))
    && (value.migrationNotice === undefined || typeof value.migrationNotice === 'boolean')
    && (value.upgradeRequired === undefined || typeof value.upgradeRequired === 'boolean')
    && (value.catalog === undefined || isCatalog(value.catalog))
    && (value.panelVisible == null || typeof value.panelVisible === 'boolean')
    && (value.panelSession == null || (Number.isSafeInteger(value.panelSession) && Number(value.panelSession) > 0))
    && (value.screen == null || isPanelScreen(value.screen))
    && (value.panelProtocol == null || (Number.isSafeInteger(value.panelProtocol) && Number(value.panelProtocol) > 0))
    && (value.pending === null || (isObject(value.pending)
      && typeof value.pending.name === 'string' && typeof value.pending.code === 'string'));
}

export function readingFor(card: Card, metrics: Metrics | null): MetricReading | undefined {
  if (!metrics || !isMonitoredMetric(card.metric)) return;
  const key = metricKey(card);
  if (metrics.values) return Object.hasOwn(metrics.values, key) ? metrics.values[key] : undefined;
  if (card.metric === 'cpu') return { value: metrics.cpu, unit: '%', percent: metrics.cpu };
  if (card.metric === 'ram') return {
    value: metrics.ram, unit: '%', percent: metrics.ram,
    detail: `${formatMetricNumber(metrics.usedMiB / 1024)} из ${formatMetricNumber(metrics.totalMiB / 1024)} ГиБ`,
  };
}

export function metricKey(card: Card): string {
  return card.metric === watchedProcessMetric ? `${card.metric}:${card.process ?? ''}` : card.metric;
}

export function panelVisibility(layout: Layout, visible: boolean, intersecting: ReadonlySet<string>,
  view: ViewOrientation = 'portrait', pageId?: string, otherPageId?: string): Extract<PanelRequest, { type: 'visibility' }> {
  const cards = new Set<string>();
  if (visible) {
    const page = pageForView(layout, view, pageId);
    const other = layout.dashboards[view].pages.find(candidate => candidate.id === otherPageId);
    for (const card of other && other !== page ? [...page.cards, ...other.cards] : page.cards) {
      if (card.metric !== navigationMetric && intersecting.has(card.id)) cards.add(card.id);
    }
  }
  return { type: 'visibility', version: layout.version, visible, cards: [...cards] };
}

export function descriptorLabel(descriptor: MetricDescriptor): string {
  return [...descriptor.label].slice(0, 32).join('');
}

const groupLabels: Record<string, string> = {
  CPU: 'Процессор', GPU: 'Видеокарта', RAM: 'Оперативная память',
  Storage: 'Накопители', Network: 'Сеть', Processes: 'Процессы', Media: 'Медиа',
};

export function metricGroupLabel(group: string): string {
  return Object.hasOwn(groupLabels, group) ? groupLabels[group] : group;
}

export function parsePanelUpdate(data: unknown): PanelUpdate | null {
  if (typeof data !== 'string') return null;
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return null;
  }
  if (!isObject(value)) return null;
  if (value.type === 'offline') return { type: 'offline' };
  if (value.type === 'foreground') return { type: 'foreground' };
  if (value.type === 'screen' && isPanelScreen(value.screen)) return { type: 'screen', screen: value.screen };
  if (value.type === 'openPage' && typeof value.version === 'number' && Number.isSafeInteger(value.version) && value.version > 0
    && (value.orientation === 'portrait' || value.orientation === 'landscape') && isId(value.pageId)) {
    return { type: 'openPage', version: value.version, orientation: value.orientation, pageId: value.pageId };
  }
  if (value.type === 'layout') {
    const layout = readLayout(value.layout);
    return layout ? { type: 'layout', layout } : null;
  }
  if (value.type === 'target' && typeof value.version === 'number' && Number.isSafeInteger(value.version))
    return { type: 'target', version: value.version, ...(value.returning === true && {returning:true}) };
  if (value.type === 'metrics' && isMetrics(value.metrics)) {
    if (value.version === undefined) return { type: 'metrics', metrics: value.metrics };
    if (typeof value.version === 'number' && Number.isSafeInteger(value.version))
      return { type: 'metrics', metrics: value.metrics, version: value.version };
  }
  if (value.type === 'media' && isMediaState(value.media)) {
    if (value.version === undefined) return { type:'media', media:value.media };
    if (typeof value.version === 'number' && Number.isSafeInteger(value.version))
      return { type:'media', media:value.media, version:value.version };
  }
  if (value.type === 'discord' && typeof value.version === 'number' && Number.isSafeInteger(value.version)
    && value.version > 0 && isDiscordPanelState(value.discord)) {
    return { type: 'discord', version: value.version, discord: value.discord };
  }
  if (value.type === 'ack' && typeof value.id === 'number' && Number.isSafeInteger(value.id) && value.id > 0
    && typeof value.ok === 'boolean') return { type: 'ack', id: value.id, ok: value.ok };
  return null;
}

export type Draft = OrientedDashboards & { saved: Layout; monitoring?: Monitoring };

export function isDirty(draft: Draft): boolean {
  return views.some(view => dashboardsChanged(draft.dashboards[view], draft.saved.dashboards[view]))
    || monitoringChanged(draft.monitoring, draft.saved.monitoring);
}

export function sameRect(first?: Rect, second?: Rect): boolean {
  return first === second || (!!first && !!second
    && first.x === second.x && first.y === second.y && first.w === second.w && first.h === second.h);
}

function cardsChanged(current?: Card[], previous?: Card[]): boolean {
  if (current === previous) return false;
  if (!current || !previous || current.length !== previous.length) return true;
  return current.some((card, index) => {
    const before = previous[index];
    return card.id !== before.id || card.label !== before.label || card.metric !== before.metric
      || card.color !== before.color || card.bar !== before.bar || card.process !== before.process
      || card.parts?.join() !== before.parts?.join()
      || !sameSettings(card.widget, before.widget) || !sameSettings(card.overrides, before.overrides)
      || !!card.chart !== !!before.chart || !sameRect(card.rect, before.rect)
      || !sameNavigationButton(card.navigation, before.navigation);
  });
}

function sameSettings(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((item, i) => sameSettings(item, b[i]));
  return isObject(a) && isObject(b) && Object.keys(a).length === Object.keys(b).length
    && Object.keys(a).every(key => sameSettings(a[key], b[key]));
}

function pagesChanged(current: Page, previous: Page): boolean {
  if (current === previous) return false;
  const { cards, ...settings } = current;
  const { cards: previousCards, ...previousSettings } = previous;
  return cardsChanged(cards, previousCards) || !sameSettings(settings, previousSettings);
}

function dashboardsChanged(current: Dashboard, previous: Dashboard): boolean {
  if (current === previous) return false;
  const { pages, navigation, ...settings } = current;
  const { pages: previousPages, navigation: previousNavigation, ...previousSettings } = previous;
  return !sameDashboardNavigation(navigation, previousNavigation) || pages.length !== previousPages.length || pages.some((page, index) => pagesChanged(page, previousPages[index]))
    || !sameSettings(settings, previousSettings);
}

export function editDashboard(draft: Draft, view: ViewOrientation, pages: Page[]): Draft {
  return { ...draft, dashboards: { ...draft.dashboards, [view]: { ...draft.dashboards[view], pages } } };
}

export function editDashboardWorkspace(draft: Draft, view: ViewOrientation, changes: Partial<DashboardWorkspace>): Draft {
  const dashboard = draft.dashboards[view];
  const before = dashboard.workspace ?? defaultWorkspace;
  const workspace = { ...before, ...changes };
  if (!isDashboardWorkspace(workspace) || sameSettings(before, workspace)) return draft;
  return { ...draft, dashboards: { ...draft.dashboards, [view]: { ...dashboard, workspace } } };
}

export function editPageAppearance(draft: Draft, view: ViewOrientation, pageId: string, changes: Partial<PageAppearance>): Draft {
  const { pages } = draft.dashboards[view];
  const page = pages.find(item => item.id === pageId);
  if (!page) return draft;
  const before = page.appearance ?? defaultPageAppearance;
  const appearance = { ...before, ...changes };
  if (!isPageAppearance(appearance) || sameSettings(before, appearance)) return draft;
  return editDashboard(draft, view, pages.map(item => item === page ? { ...page, appearance } : item));
}

export function editPageCanvas(draft: Draft, view: ViewOrientation, pageId: string, changes: Partial<PageCanvas>): Draft {
  const { pages } = draft.dashboards[view];
  const page = pages.find(item => item.id === pageId);
  if (!page) return draft;
  const before = page.canvas ?? defaultPageCanvas(view);
  const canvas = { ...before, ...changes };
  if (!isPageCanvas(canvas) || sameSettings(before, canvas)) return draft;
  const responsiveOrder = canvas.mode === 'responsive' && !page.responsiveOrder
    ? { responsiveOrder: page.cards.map(card => card.id) } : {};
  return editDashboard(draft, view, pages.map(item => item === page ? { ...page, canvas, ...responsiveOrder } : item));
}

export function editCards(draft: Draft, view: ViewOrientation, update: (cards: Card[]) => Card[], pageId?: string): Draft {
  const page = pageForView(draft, view, pageId);
  const cards = update(page.cards);
  if (!cardsChanged(cards, page.cards)) return draft;
  const responsiveOrder = page.responsiveOrder
    ? { responsiveOrder: cardsInResponsiveOrder(cards, page.responsiveOrder).map(card => card.id) } : {};
  const edited = { ...page, cards, ...responsiveOrder };
  return editDashboard(draft, view, draft.dashboards[view].pages.map(item => item === page ? edited : item));
}

export function editDashboardNavigation(draft: Draft, view: ViewOrientation, changes: Partial<DashboardNavigation>): Draft {
  const { navigation: previous = defaultDashboardNavigation, ...settings } = draft.dashboards[view];
  const navigation = { ...previous, ...changes };
  if (!isDashboardNavigation(navigation) || sameDashboardNavigation(navigation, previous)) return draft;
  const dashboard = sameDashboardNavigation(navigation) ? settings : { ...settings, navigation };
  return { ...draft, dashboards: { ...draft.dashboards, [view]: dashboard } };
}

export function editDashboardRotation(draft: Draft, view: ViewOrientation, changes: Partial<DashboardRotation>): Draft {
  const { rotation: previous, ...settings } = draft.dashboards[view];
  const current = { ...defaultDashboardRotation, ...previous };
  const rotation = { ...current, ...changes };
  if (!isDashboardRotation(rotation) || (current.enabled === rotation.enabled
    && current.interactionPauseSeconds === rotation.interactionPauseSeconds)) return draft;
  const { enabled, interactionPauseSeconds } = rotation;
  const usesDefaultPause = interactionPauseSeconds === defaultDashboardRotation.interactionPauseSeconds;
  const dashboard = !enabled && usesDefaultPause ? settings : {
    ...settings,
    rotation: usesDefaultPause ? { enabled } : { enabled, interactionPauseSeconds },
  };
  return { ...draft, dashboards: { ...draft.dashboards, [view]: dashboard } };
}

export function editDashboardTransition(draft: Draft, view: ViewOrientation, changes: Partial<DashboardTransition>): Draft {
  const { transition: before = defaultDashboardTransition, ...settings } = draft.dashboards[view];
  const transition = { ...before, ...changes };
  if (!isDashboardTransition(transition)
    || (transition.effect === before.effect && transition.durationMs === before.durationMs)) return draft;
  const dashboard = transition.effect === defaultDashboardTransition.effect
    && transition.durationMs === defaultDashboardTransition.durationMs ? settings : { ...settings, transition };
  return { ...draft, dashboards: { ...draft.dashboards, [view]: dashboard } };
}

export function editPageRotation(draft: Draft, view: ViewOrientation, id: string, changes: Partial<PageRotation>): Draft {
  const { pages } = draft.dashboards[view];
  const page = pages.find(item => item.id === id);
  if (!page) return draft;
  const { rotation: previous = defaultPageRotation, ...settings } = page;
  const rotation = { ...previous, ...changes };
  if (!isPageRotation(rotation) || (rotation.included === previous.included
    && rotation.durationSeconds === previous.durationSeconds)) return draft;
  const edited = rotation.included === defaultPageRotation.included
    && rotation.durationSeconds === defaultPageRotation.durationSeconds ? settings : { ...settings, rotation };
  return editDashboard(draft, view, pages.map(item => item === page ? edited : item));
}

function monitoringChanged(current = defaultMonitoring, saved = defaultMonitoring): boolean {
  if (current === saved) return false;
  return current.profile !== saved.profile || current.minutes !== saved.minutes || current.hidden !== saved.hidden
    || current.disconnected !== saved.disconnected || [...Object.keys(current.rules), ...Object.keys(saved.rules)].some(id => {
      const next = monitoringRule(current, id);
      const previous = monitoringRule(saved, id);
      return next.mode !== previous.mode || next.intervalMs !== previous.intervalMs;
    });
}

export function mergeMonitoring(before = defaultMonitoring, edited = defaultMonitoring, latest = defaultMonitoring): Monitoring | undefined {
  const useEdit = <T,>(original: T, edit: T, remote: T) => original === edit ? remote : edit;
  const ids = new Set([...Object.keys(before.rules), ...Object.keys(edited.rules), ...Object.keys(latest.rules)]);
  const rules = Object.fromEntries([...ids].map(id => {
    const prior = monitoringRule(before, id);
    const local = monitoringRule(edited, id);
    const remote = monitoringRule(latest, id);
    return [id, {
      mode: useEdit(prior.mode, local.mode, remote.mode),
      intervalMs: useEdit(prior.intervalMs, local.intervalMs, remote.intervalMs),
    }];
  }));
  return normalizeMonitoring({
    profile: useEdit(before.profile, edited.profile, latest.profile),
    minutes: useEdit(before.minutes, edited.minutes, latest.minutes),
    hidden: useEdit(before.hidden, edited.hidden, latest.hidden),
    disconnected: useEdit(before.disconnected, edited.disconnected, latest.disconnected),
    rules,
  });
}

export function receiveLayout(draft: Draft | null, saved: Layout): Draft {
  if (draft && saved.version <= draft.saved.version) return draft;
  const monitoring = normalizeMonitoring(saved.monitoring);
  const latest: Draft = {
    saved,
    dashboards: saved.dashboards,
    ...(monitoring && { monitoring }),
  };
  if (!draft || !isDirty(draft)) return latest;
  // Keep the original version for HTTP 409 if either edit would overwrite the other.
  return mergeIndependentChanges(draft.saved, draft, latest) ?? draft;
}

function mergeDashboard(before: Dashboard, edited: Dashboard, latest: Dashboard): Dashboard {
  if (!dashboardsChanged(edited, before)) return latest;
  const { pages, navigation, transition, workspace, ...settings } = edited;
  const { pages: previousPages, navigation: previousNavigation, transition: previousTransition, workspace: previousWorkspace, ...previousSettings } = before;
  const { pages: latestPages, navigation: latestNavigation, transition: latestTransition, workspace: latestWorkspace, ...latestSettings } = latest;
  const mergedNavigation = sameDashboardNavigation(navigation, previousNavigation) ? latestNavigation : navigation;
  const byId = new Map(previousPages.map(page => [page.id, page]));
  const changed = new Map(pages.map(page => [page.id, page]));
  const remote = new Map(latestPages.map(page => [page.id, page]));
  const merged = new Map<string, Page>();
  for (const page of pages) {
    const previous = byId.get(page.id);
    const updated = !previous || pagesChanged(page, previous) ? page : remote.get(page.id);
    if (updated) merged.set(page.id, updated);
  }
  const ordered: Page[] = [];
  const localOrderChanged = pages.map(page => page.id).join() !== previousPages.map(page => page.id).join();
  for (const page of localOrderChanged ? pages : latestPages) {
    const updated = merged.get(page.id);
    if (updated) ordered.push(updated);
    else if (!byId.has(page.id) && !changed.has(page.id)) ordered.push(page);
    merged.delete(page.id);
  }
  for (const page of merged.values()) ordered.push(page);
  if (localOrderChanged) ordered.push(...latestPages.filter(page => !byId.has(page.id) && !changed.has(page.id)));
  const mergedTransition = transition?.effect === previousTransition?.effect
    && transition?.durationMs === previousTransition?.durationMs ? latestTransition : transition;
  const mergedWorkspace = sameSettings(workspace, previousWorkspace) ? latestWorkspace : workspace;
  return {
    ...(sameSettings(settings, previousSettings) ? latestSettings : settings),
    ...(mergedNavigation && { navigation: mergedNavigation }),
    ...(mergedTransition && { transition: mergedTransition }),
    ...(mergedWorkspace && { workspace: mergedWorkspace }),
    pages: ordered,
  };
}

function mergeIndependentChanges(before: Layout | Draft, edited: Draft, latest: Draft): Draft | undefined {
  const merged = applyDraftChanges(before, edited, latest);
  const reversed = applyDraftChanges(before, latest, edited);
  const publication = layoutForPublication(merged);
  return isLayout(publication) && !isDirty({ ...reversed, saved: publication }) ? merged : undefined;
}

function applyDraftChanges(before: Layout | Draft, edited: Draft, latest: Draft): Draft {
  const dashboards = {
    portrait: mergeDashboard(before.dashboards.portrait, edited.dashboards.portrait, latest.dashboards.portrait),
    landscape: mergeDashboard(before.dashboards.landscape, edited.dashboards.landscape, latest.dashboards.landscape),
  };
  const monitoring = mergeMonitoring(before.monitoring, edited.monitoring, latest.monitoring);
  return { saved: latest.saved, dashboards, ...(monitoring && { monitoring }) };
}

export function layoutForPublication(draft: Draft): Layout {
  const monitoring = normalizeMonitoring(draft.monitoring);
  const cleanDashboard = (dashboard: Dashboard) => ({
    ...dashboard,
    pages: dashboard.pages.map(page => ({
      ...page,
      cards: page.cards.map(({ chart, ...card }) => chart ? { ...card, chart } : card),
    })),
  });
  return {
    version: draft.saved.version,
    dashboards: {
      portrait: cleanDashboard(draft.dashboards.portrait),
      landscape: cleanDashboard(draft.dashboards.landscape),
    },
    ...(monitoring && { monitoring }),
  };
}

export function confirmPublication(draft: Draft, sent: Layout): Draft {
  const published = { ...sent, version: sent.version + 1 };
  if (draft.saved.version > published.version) return draft;
  return { ...draft, saved: published };
}

type DraftEdit = { before: Draft; after: Draft; view?: ViewOrientation; group?: number };
export type DraftHistory = { draft: Draft | null; past: DraftEdit[]; future: DraftEdit[]; view?: ViewOrientation };
const undoLimit = 100;

export function recordEdit(history: DraftHistory, update: (draft: Draft) => Draft,
  view?: ViewOrientation, group?: number): DraftHistory {
  if (!history.draft) return history;
  const draft = update(history.draft);
  if (draft === history.draft || !isDirty({ ...draft, saved: layoutForPublication(history.draft) })) return history;
  const last = history.past.at(-1);
  const past = group !== undefined && group === last?.group && last.after === history.draft
    ? [...history.past.slice(0, -1), { ...last, after: draft }]
    : [...history.past.slice(1 - undoLimit), { before: history.draft, after: draft, view, group }];
  return { ...history, draft, past, future: [] };
}

export function travelHistory(history: DraftHistory, direction: 'undo' | 'redo'): DraftHistory {
  const undo = direction === 'undo';
  const source = undo ? history.past : history.future;
  const entry = source.at(-1);
  if (!history.draft || !entry) return history;
  const [from, to] = undo ? [entry.after, entry.before] : [entry.before, entry.after];
  const draft = from.saved.version === history.draft.saved.version
    ? applyDraftChanges(from, to, history.draft) : mergeIndependentChanges(from, to, history.draft);
  if (!draft) return history;
  return {
    draft,
    past: undo ? source.slice(0, -1) : [...history.past, entry],
    future: undo ? [...history.future, entry] : source.slice(0, -1),
    view: entry.view ?? history.view,
  };
}

export function moveCard(cards: Card[], from: number, to: number): Card[] {
  if (from === to || from < 0 || from >= cards.length || to < 0 || to >= cards.length) return cards;
  const next = cards.slice();
  const [card] = next.splice(from, 1);
  next.splice(to, 0, card);
  return next;
}
