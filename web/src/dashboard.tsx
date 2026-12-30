import { useCallback, useContext, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react';
import { adjustRect } from './geometry';
import { HistoryChart } from './history-chart';
import { WidgetView } from './widget-view';
import { WidgetContext, type WidgetControls } from './widget-controls';
import { Icon, metricIcon } from './icons';
import { NavigationCard } from './navigation-card';
import type { NavigationButton } from './navigation-cards';
import { MediaCard, type MediaControls } from './media-cards';
import { isDiscordMetric, type DiscordPanelCommand, type DiscordPanelState } from './discord';
import { DiscordCard } from './discord-widget';
import {
  defaultMonitoring, formatMetricNumber, isMediaMetric, legacyCatalog, metricKey, monitoringRule, readingFor, sameRect,
  type Card, type MediaState, type MetricDescriptor, type Metrics, type Monitoring, type Rect,
} from './model';
import { defaultWorkspace, pageBackgroundCss, type DashboardWorkspace, type PageAppearance } from './page-appearance';
import type { SafeInsets } from './panel-screen';
import { cutoutStyle, PreviewSafeInsets } from './workspace-insets';
import { defaultPageCanvas, type PageCanvas } from './page-canvas';
import { PageCanvasView, type CanvasWarnings } from './page-canvas-view';
import type { ScreenSize } from './preview-screen';
import { ResponsiveCards } from './responsive-cards';
import { cardsInResponsiveOrder } from './responsive-layout';
import './dashboard.css';

export type ObserveMetric = (element: HTMLElement, id: string) => () => void;
type OnArrange = (cards: Card[], changedId: string) => void;

export function Dashboard({ cards, metrics, media = null, mediaControls, selected, onSelect, catalog = legacyCatalog,
  discord = null, sendDiscord, discordDemo = false, discordPending,
  published, monitoring = defaultMonitoring, observeMetric, landscape = false, snap = false, showGrid = false, onArrange, onNavigationButton, navigationPinned,
  canvas = defaultPageCanvas(landscape ? 'landscape' : 'portrait'), onWorkAreaChange, onCanvasWarnings, responsiveOrder, onResponsiveReorder,
  appearance, pageName, workspace, safeInsets }: {
  appearance?: PageAppearance; pageName?: string; workspace?: DashboardWorkspace; safeInsets?: SafeInsets;
  discord?: DiscordPanelState | null; sendDiscord?: (cardId: string, command: DiscordPanelCommand) => void;
  discordDemo?: boolean; discordPending?: ReadonlySet<string>;
  cards: Card[]; metrics: Metrics | null; media?: MediaState | null; mediaControls?: MediaControls;
  selected?: string; onSelect?: (id: string) => void; catalog?: MetricDescriptor[]; published?: Card[];
  monitoring?: Monitoring; observeMetric?: ObserveMetric; landscape?: boolean; snap?: boolean; showGrid?: boolean; onArrange?: OnArrange;
  onNavigationButton?: (button: NavigationButton) => void; navigationPinned?: boolean;
  canvas?: PageCanvas; responsiveOrder?: readonly string[]; onResponsiveReorder?: (id: string, index: number) => void;
  onWorkAreaChange?: (area: ScreenSize) => void; onCanvasWarnings?: (warnings: CanvasWarnings) => void;
}) {
  const previewInsets = useContext(PreviewSafeInsets);
  const { showBrand, showStatus, showPageName, avoidCutout } = workspace ?? defaultWorkspace;
  const title = showPageName ? pageName : undefined;
  const showHeader = showBrand || showStatus || !!title;
  const appearanceStyle = {
    ...cutoutStyle(safeInsets ?? previewInsets, avoidCutout),
    ...(workspace && {
      '--dashboard-padding': `${workspace.padding}px`,
      '--dashboard-card-gap': `${workspace.gap}px`,
      '--dashboard-card-radius': `${workspace.cardRadius}px`,
    }),
    ...(appearance && {
      '--page-background': pageBackgroundCss(appearance.background),
      '--dashboard-background': appearance.background.color,
      '--dashboard-card-opacity': `${appearance.cardOpacity}%`,
    }),
  } as CSSProperties;
  const publishedKeys = published && new Set(published.map(metricKey));
  const publishedCharts = published && new Set(published.filter(card => card.chart).map(metricKey));
  const hasDiscord = cards.some(card => isDiscordMetric(card.metric));
  const live = !!(metrics || media || (hasDiscord && !discordDemo && discord));
  const positioned = cards.length > 0 && cards.every((card): card is Card & { rect: Rect } => !!card.rect);
  const responsive = canvas.mode === 'responsive';
  const ordered = responsive ? cardsInResponsiveOrder(cards, responsiveOrder) : cards;
  const contents = ordered.map(card => {
    const select = onSelect ? () => onSelect(card.id) : undefined;
    const button = card.navigation;
    if (button) {
      const click = select ?? (onNavigationButton ? () => onNavigationButton(button) : undefined);
      return <NavigationCard key={card.id} card={card} button={button} selected={selected === card.id}
        onClick={click} pinned={select ? undefined : navigationPinned} />;
    }
    if (isDiscordMetric(card.metric)) return <DiscordCard key={card.id} card={card} discord={discord}
      send={sendDiscord} error={mediaControls?.errors.get(card.id)} observeMetric={observeMetric}
      pending={discordPending?.has(card.id)}
      selected={selected === card.id} onSelect={select} />;
    if (isMediaMetric(card.metric)) return <MediaCard key={card.id} card={{ ...card, metric: card.metric }} media={media}
      controls={mediaControls} observeMetric={observeMetric} connected={live} selected={selected === card.id} onSelect={select} />;

    const descriptor = catalog.find(item => item.id === card.metric);
    const key = metricKey(card);
    const pending = publishedKeys && !publishedKeys.has(key);
    const off = monitoringRule(monitoring, card.metric).mode === 'off';
    const detail = pending ? 'Данные после применения' : off ? 'Сбор отключён' : undefined;
    const reading = (off ? undefined : readingFor(card, metrics)) ?? (detail ? { value: null, unit: '', detail } : undefined);
    const chartWaiting = (publishedCharts && !publishedCharts.has(key)) ? 'История после применения'
      : reading?.value == null && reading?.detail ? reading.detail : 'Собираем историю';
    return <MetricCard key={card.id} card={card} reading={reading} descriptor={descriptor}
      metrics={metrics} monitoring={monitoring}
      controls={card.widget ? {media, discord, pinned:navigationPinned, navigate:select ? undefined : onNavigationButton,
        send:mediaControls && (cmd => mediaControls.send(card.id,cmd)),
        voice:sendDiscord && !discordPending?.has(card.id) ? cmd => sendDiscord(card.id,cmd) : undefined} : undefined}
      failed={mediaControls?.errors.has(card.id)}
      selected={selected === card.id} onClick={select} minutes={monitoring.minutes}
      chartWaiting={chartWaiting} observeMetric={observeMetric} />;
  });
  const columns = Math.max(1, Math.min(cards.length, landscape ? 3 : 2));
  const rows = Math.max(1, Math.ceil(cards.length / columns));
  const gridStyle = { '--canvas-columns': columns, '--canvas-rows': rows } as CSSProperties;
  return <section className={`dashboard${landscape ? ' is-landscape' : ''}${positioned ? ' is-positioned' : ''}${showHeader ? ' has-header' : ''}`} style={appearanceStyle} aria-label="Панель мониторинга">
    {showHeader && <header className="dashboard-header">
      {showBrand && <div className="dashboard-title"><Icon name="logo" size={23} />Phone Board</div>}
      {title && <div className="dashboard-page-title">{title}</div>}
      {showStatus && <span className={`dashboard-status${live ? ' is-live' : ''}`}>
        <span aria-hidden="true" />{discordDemo && hasDiscord ? 'Discord · демо' : live ? 'Данные с ПК' : 'Ожидание данных'}
      </span>}
    </header>}
    <PageCanvasView canvas={canvas} onWorkAreaChange={onWorkAreaChange} onWarningsChange={onCanvasWarnings}>
      {responsive ? (area: ScreenSize) => <ResponsiveCards cards={ordered} contents={contents} area={area} gap={workspace?.gap}
        onReorder={onResponsiveReorder} />
        : positioned ? <PositionedCards key={landscape ? 'landscape' : 'portrait'} cards={cards} contents={contents}
        selected={selected} onSelect={onSelect} snap={snap} showGrid={showGrid} onArrange={onArrange} />
        : <div className="dashboard-grid canvas-grid" style={gridStyle}>{contents}</div>}
    </PageCanvasView>
  </section>;
}

type Gesture = {
  id: string; pointer: number; left: number; top: number; width: number; height: number; rect: Rect;
  resize: boolean; moved: boolean;
};

function PositionedCards({ cards, contents, selected, onSelect, snap, showGrid, onArrange }: {
  cards: (Card & { rect: Rect })[]; contents: ReactNode[]; selected?: string; onSelect?: (id: string) => void;
  snap: boolean; showGrid: boolean; onArrange?: OnArrange;
}) {
  const field = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const [preview, setPreview] = useState<{ id: string; rect: Rect }>();

  function start(event: PointerEvent, card: Card & { rect: Rect }) {
    if (!onArrange || event.button !== 0 || !event.isPrimary || gesture.current || !field.current) return;
    const { width, height } = field.current.getBoundingClientRect();
    if (!width || !height) return;
    gesture.current = {
      id: card.id, pointer: event.pointerId, left: event.clientX, top: event.clientY, width, height,
      rect: card.rect, moved: false,
      resize: event.target instanceof Element && !!event.target.closest('.dashboard-resize'),
    };
    field.current.setPointerCapture(event.pointerId);
    onSelect?.(card.id);
  }

  function update(event: PointerEvent, commit: boolean) {
    const active = gesture.current;
    if (!active || event.pointerId !== active.pointer) return;
    const dx = event.clientX - active.left;
    const dy = event.clientY - active.top;
    active.moved ||= Math.hypot(dx, dy) >= 3;
    const rect = active.moved ? adjustRect(active.rect, dx * 1000 / active.width, dy * 1000 / active.height, active.resize, snap) : active.rect;
    if (!commit) {
      setPreview(previous => previous?.id === active.id && sameRect(previous.rect, rect) ? previous : { id: active.id, rect });
      return;
    }
    cancel(event);
    const card = cards.find(item => item.id === active.id);
    if (card && sameRect(card.rect, active.rect) && !sameRect(card.rect, rect)) {
      onArrange?.(cards.map(item => item.id === active.id ? { ...item, rect } : item), active.id);
    }
  }

  function cancel(event: PointerEvent) {
    if (gesture.current?.pointer !== event.pointerId) return;
    gesture.current = null;
    setPreview(undefined);
  }

  return <div ref={field} className={`dashboard-field positioned-field${onArrange && showGrid ? ' has-guide' : ''}`}
    onPointerMove={event => update(event, false)} onPointerUp={event => update(event, true)}
    onPointerCancel={cancel} onLostPointerCapture={cancel}>
    {cards.map((card, index) => {
      const rect = preview?.id === card.id ? preview.rect : card.rect;
      const style = { left: `${rect.x / 10}%`, top: `${rect.y / 10}%`, width: `${rect.w / 10}%`, height: `${rect.h / 10}%` };
      return <div key={card.id} className={`dashboard-card-position${onArrange ? ' is-arrangeable' : ''}`}
        style={style} onPointerDown={onArrange ? event => start(event, card) : undefined}>
        {contents[index]}
        {onArrange && selected === card.id && <span className="dashboard-resize" title="Изменить размер" aria-hidden="true" />}
      </div>;
    })}
  </div>;
}

function MetricCard({ card, reading, descriptor, selected, onClick, minutes, chartWaiting, observeMetric, metrics, monitoring, controls, failed }: {
  controls?: WidgetControls; failed?: boolean;
  metrics: Metrics | null; monitoring: Monitoring;
  card: Card; reading: ReturnType<typeof readingFor>; descriptor?: MetricDescriptor; selected: boolean; onClick?: () => void;
  minutes: number; chartWaiting: string; observeMetric?: ObserveMetric;
}) {
  const observe = useCallback((element: HTMLElement | null) => {
    if (observeMetric && element) return observeMetric(element, card.id);
  }, [card.id, observeMetric]);
  const value = reading?.value;
  const display = typeof value === 'number' ? formatMetricNumber(value) : value ?? '—';
  const unit = value != null && reading?.unit;
  const percent = reading?.percent;
  const showBar = card.bar && percent !== undefined;
  const perCore = card.metric === 'cpu.cores' || card.metric === 'cpu.logical';
  const style = { '--accent': card.color, '--value': `${Math.min(100, Math.max(0, percent ?? 0))}%` } as CSSProperties;
  if (card.widget) Object.assign(style, { padding: 0, overflow: 'hidden', background: 'transparent', borderColor: selected ? card.color : 'transparent' });
  const contents = card.widget ? <WidgetContext.Provider value={controls ?? {}}>
    <WidgetView widget={card.widget} overrides={card.overrides} metrics={metrics} monitoring={monitoring} />
    {failed && <span className="media-error" role="status">Действие не выполнено</span>}
  </WidgetContext.Provider> : <>
    <span className="metric-header">
      <span className="metric-icon"><Icon name={metricIcon(card.metric, descriptor?.group)} size={18} /></span>
      <span className="metric-label">{card.label || descriptor?.label || card.metric}
        {card.process && <span className="metric-process">{card.process}</span>}
      </span>
    </span>
    <span className={`metric-value${typeof value === 'string' || display.length > 6 ? ' is-compact' : ''}${typeof value === 'number' ? ' is-number' : ''}`}>
      {display}{unit && <span className="metric-unit"> {unit}</span>}
      {perCore && value != null && <span className="metric-unit"> макс.</span>}
    </span>
    {showBar && <span className="metric-bar" aria-hidden="true"><span /></span>}
    {card.chart && <HistoryChart series={reading?.series} unit={reading?.unit ?? ''} minutes={minutes}
      color={card.color} waiting={chartWaiting} />}
    {reading?.detail && (!card.chart || chartWaiting !== reading.detail || reading.series?.some(point => point[1] !== null))
      && <span className="metric-detail">{reading.detail}</span>}
    {!!reading?.rows?.length && <span className={perCore ? 'metric-rows cores' : 'metric-rows'}>
      {reading.rows.map((row, index) => <span className="metric-row" key={index}>
        <span>{row.label}</span><span>{row.value}</span>
      </span>)}
    </span>}
  </>;
  if (onClick) return <button type="button" className={`metric-card${selected ? ' is-selected' : ''}`}
    aria-pressed={selected} style={style} onClick={onClick}>{contents}</button>;
  return <article className="metric-card" style={style} ref={observe}>{contents}</article>;
}
