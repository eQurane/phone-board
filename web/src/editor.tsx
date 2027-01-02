import { BuilderPreview, useLivePreview } from './live-preview';
import { DeliveryStatus } from './delivery-status';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type Ref } from 'react';
import { createRoot } from 'react-dom/client';
import { AgentError, agentClient, getEditorToken } from './agent';
import { useEditorDraft, type Workspace, type WidgetDraft } from './editor-draft';
import { PagedDashboard } from './paged-dashboard';
import { NavigationCardFields, RemoveLinkedPageDialog, navigationOption } from './editor-navigation-cards';
import { adaptWidgetLinks, defaultNavigationButton, navigationMetric } from './navigation-cards';
import { PageAppearanceSettings, WorkspaceSettings } from './editor-appearance';
import { PageCanvasSettings } from './editor-page-canvas';
import { CopyPageDialog, PageList } from './editor-page-list';
import { NavigationSettings } from './editor-navigation-settings';
import { defaultPageCanvas, phoneCanvasSize } from './page-canvas';
import type { CanvasWarnings } from './page-canvas-view';
import { EditorInteractivePreview } from './editor-interactive-preview';
import { EditorPreviewScreen } from './editor-preview-screen';
import { DiscordDialog } from './discord-dialog';
import { demoDiscord, DiscordPartsEditor } from './discord-editor';
import { arrangeCards, clampRect } from './geometry';
import { Icon, metricIcon } from './icons';
import { MonitoringDialog } from './monitoring-dialog';
import { WidgetLibrary, Publications } from './widget-library';
import { Packages } from './packages';
import { Storage } from './storage';
import { WidgetContext } from './widget-controls';
import { CardParameters } from './widget-fields';
import { planWidgetSave, replaceResource, widgetCard } from './widgets';
import { ResourceLoader } from './resource-view';
import { cardsInResponsiveOrder } from './responsive-layout';
import {
  addPage, clonePage, copyPageToOrientation, countPageLinks, insertPage, movePage, moveResponsiveCard, removePage, renamePage,
  type PageCopyMode, type PageLinkResolution,
} from './page-operations';
import { RotationSettings } from './rotation-settings';
import {
  cardLimit, colors, confirmPublication, defaultMonitoring, descriptorLabel, editCards,
  editDashboardNavigation, editDashboardRotation, editDashboardTransition, editDashboardWorkspace,
  editPageAppearance, editPageCanvas, editPageRotation, initialView,
  hasDiscordCards, usesMedia, isDirty, isLayout, isProcessName, layoutForPublication, legacyCatalog, mergeMonitoring, metricGroupLabel,
  moveCard, orientations, pageForView, pageLimit, panelProtocol, receiveLayout, recordEdit, travelHistory, watchedProcessMetric,
  type AgentState, type PhoneStatus, type Card, type Draft, type DraftHistory, type Layout, type MetricDescriptor,
  type Orientation, type Page, type Rect, type ViewOrientation,
} from './model';
import './editor.css';

const token = getEditorToken();
const client = agentClient(token);

function Editor() {
  const [agent, setAgent] = useState<AgentState | null>(null);
  const [connection, setConnection] = useState<'loading' | 'ready' | 'offline' | 'denied'>(token ? 'loading' : 'denied');
  const [history, setHistory] = useState<DraftHistory>({ draft: null, past: [], future: [] });
  const draft = history.draft;
  const view = history.view ?? initialView(draft?.saved.orientation);
  const landscape = view === 'landscape';
  const [pageClick, setPageClick] = useState(0);
  const [pageSelection, setPageSelection] = useState<Partial<Record<ViewOrientation, string>>>({});
  const [widgetDraft, setWidgetDraft] = useState<WidgetDraft>();
  const restore = useCallback((published: Layout, data?: Workspace) => {
    const resumed = receiveLayout(null, data?.layout ?? published);
    setHistory({ draft: { ...resumed, saved: published }, view: data?.view ?? initialView(published.orientation), past: [], future: [] });
    setPageSelection(data?.pages ?? {});
    setWidgetDraft(data?.widget);
    setPicker(data?.widget ? { mode: 'library' } : undefined);
    setInteractivePreview(undefined);
    setRemovePageId(undefined);
    setCopyPageId(undefined);
    setShowMonitoring(false);
    setShowDiscord(false);
    setShowPairing(false);
    setNotice(undefined);
  }, []);
  const [selection, setSelection] = useState<Partial<Record<string, string>>>({});
  const {showGrid=true,snap=true} = agent?.editorSettings ?? {};
  async function saveGrid(values:NonNullable<AgentState['editorSettings']>) {
    try {
      await client.editorSettings(values);
      setAgent(current=>current && {...current,editorSettings:values});
    } catch (error) {
      setNotice({text:String(error),error:true});
    }
  }
  const [removePageId, setRemovePageId] = useState<string>();
  const [copyPageId, setCopyPageId] = useState<string>();
  const [showPairing, setShowPairing] = useState(false);
  const [showMonitoring, setShowMonitoring] = useState(false);
  const [showDiscord, setShowDiscord] = useState(false);
  const [sample, setSample] = useState<boolean>();
  const [publishing, setPublishing] = useState(false);
  const [libraryBusy, setLibraryBusy] = useState(false);
  const autosave = useEditorDraft(token, draft, view, pageSelection, widgetDraft, restore, client.setGeneration, publishing || libraryBusy);
  const readOnly = !autosave.owner || autosave.transferring;
  // Modal dialogs escape their parent's inert state. Freeze them until the
  // agent confirms the handoff or returns control after a failed write.
  useLayoutEffect(() => {
    if (!readOnly) return;
    const dialogs = document.querySelectorAll<HTMLDialogElement>('dialog[open]:not([inert])');
    dialogs.forEach(dialog => { dialog.inert = true; });
    return () => dialogs.forEach(dialog => { dialog.inert = false; });
  }, [readOnly]);
  const [interactivePreview, setInteractivePreview] = useState<{ draft: Draft; view: ViewOrientation; pageId: string }>();
  const previewing = !!interactivePreview;
  // Series use the window of the snapshot actually shown on the phone.
  const draftMonitoring = (interactivePreview?.draft ?? draft)?.monitoring ?? defaultMonitoring;
  const liveMinutes = agent?.panelMinutes ?? agent?.layout.monitoring?.minutes ?? defaultMonitoring.minutes;
  const previewMonitoring = useMemo(() => ({ ...draftMonitoring, minutes: liveMinutes }), [draftMonitoring, liveMinutes]);
  const [notice, setNotice] = useState<{ text: string; error: boolean }>();
  const [picker, setPicker] = useState<{ mode: 'add' | 'library' | 'history' | 'packages' } | { mode: 'change'; cardId: string }>();
  const [canvasWarnings, setCanvasWarnings] = useState<CanvasWarnings>();
  const warnAboutCanvas = useCallback((next: CanvasWarnings) => {
    setCanvasWarnings(previous => previous?.text === next.text && previous.controls === next.controls ? previous : next);
  }, []);
  const processInput = useRef<HTMLInputElement>(null);
  const focusProcess = useRef(false);
  const publishRequest = useRef<{ latest?: Layout } | null>(null);
  const editGroup = useRef<{ count: number; active?: number }>({ count: 0 });
  const previewMedia = picker?.mode === 'library' || picker?.mode === 'add'
    || draft?.dashboards[view].pages.some(p => p.cards.some(usesMedia));

  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    let timer: number;

    async function poll() {
      try {
        const next = await client.state(controller.signal,previewMedia && !document.hidden);
        if (controller.signal.aborted) return;
        setAgent(next);
        const pending = publishRequest.current;
        if (pending) {
          if (!pending.latest || pending.latest.version < next.layout.version) pending.latest = next.layout;
        } else {
          setHistory(current => current.draft ? syncHistory(current, next.layout) : current);
        }
        setConnection('ready');
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof AgentError && (error.status === 401 || error.status === 403)) {
          setConnection('denied');
          return;
        }
        setConnection('offline');
      }
      timer = window.setTimeout(() => void poll(), 1000);
    }
    void poll();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [client,previewMedia]);

  const pages = draft?.dashboards[view].pages ?? [];
  const page = draft ? pageForView(draft, view, pageSelection[view]) : undefined;
  const pageId = page?.id;
  const deletingPage = pages.find(candidate => candidate.id === removePageId);
  const copyingPage = pages.find(candidate => candidate.id === copyPageId);
  const copyTarget = landscape ? 'portrait' : 'landscape';
  const copyDestinationPages = draft?.dashboards[copyTarget].pages ?? [];
  const cards = page?.cards ?? [];
  const canvas = page?.canvas ?? defaultPageCanvas(view);
  const responsive = canvas.mode === 'responsive';
  const displayedCards = responsive ? cardsInResponsiveOrder(cards, page?.responsiveOrder) : cards;
  const publishedCards = draft?.saved.dashboards[view].pages.find(item => item.id === pageId)?.cards ?? [];
  const positioned = !!cards[0]?.rect;
  const catalog = agent?.catalog ?? legacyCatalog;
  const quickAdd = catalog.filter(metric => metric.quickAdd !== false);
  const monitorCatalog = catalog.filter(metric => metric.intervals);
  const active = displayedCards.find(card => pageId && card.id === selection[pageId]) ?? displayedCards[0];
  const activeIndex = displayedCards.indexOf(active);
  const activeDescriptor = catalog.find(item => item.id === active?.metric);
  const pickerCard = picker?.mode === 'change' ? cards.find(card => card.id === picker.cardId) : undefined;
  const connected = connection === 'ready';
  const hasDiscord = !!draft && hasDiscordCards(draft, view);
  const previewDiscord = connected ? agent?.discord : undefined;
  const demo = hasDiscord && (sample ?? previewDiscord?.status !== 'connected');
  const phoneOnline = connected && agent?.connected;
  const liveControls = useLivePreview(connected ? agent : null, draft, view, pageId, pageClick, widgetDraft?.current,
    readOnly || publishing || previewing, autosave.preview, autosave.previewError);
  const phoneScreen = phoneOnline ? agent?.screen : null;
  const upgradeRequired = connected && agent?.upgradeRequired;
  const dirty = !!draft && isDirty(draft);
  const conflict = dirty && !publishing && !!agent && !!draft && agent.layout.version > draft.saved.version;
  const canPublish = !!draft && !readOnly && dirty && !conflict && connected && !publishing && !upgradeRequired && !previewing
    && isLayout(layoutForPublication(draft));
  const emptyPageCount = draft ? Object.values(draft.dashboards).reduce((count, dashboard) =>
    count + dashboard.pages.filter(item => !item.cards.length).length, 0) : 0;

  useEffect(() => {
    if (picker || !focusProcess.current) return;
    focusProcess.current = false;
    processInput.current?.focus();
  }, [picker]);

  useEffect(() => {
    if (readOnly || previewing || picker || showMonitoring || showPairing || showDiscord || deletingPage || copyingPage) return;
    function onKey(event: KeyboardEvent) {
      if ((!event.ctrlKey && !event.metaKey) || event.altKey || event.defaultPrevented) return;
      if (event.target instanceof HTMLElement
        && (event.target.matches('input[type="text"], input[type="number"], input[type="search"], textarea') || event.target.isContentEditable)) return;
      const key = event.code === 'KeyZ' ? 'z' : event.code === 'KeyY' ? 'y' : event.key.toLowerCase();
      if (key !== 'z' && key !== 'y') return;
      event.preventDefault();
      travel(key === 'y' || event.shiftKey ? 'redo' : 'undo');
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [readOnly, previewing, picker, showMonitoring, showPairing, showDiscord, deletingPage, copyingPage]);

  function travel(direction: 'undo' | 'redo') {
    editGroup.current.active = undefined;
    setHistory(current => travelHistory(current, direction));
    setNotice(undefined);
  }

  function setSelectedId(id?: string) {
    if (pageId) setSelection(current => ({ ...current, [pageId]: id }));
  }

  function selectPage(id: string) {
    setPageClick(n => n + 1);
    editGroup.current.active = undefined;
    setPageSelection(current => ({ ...current, [view]: id }));
  }

  function createPage() {
    const id = crypto.randomUUID();
    commit(current => addPage(current, view, id), view);
    selectPage(id);
  }

  function duplicatePage(id: string) {
    const source = pages.find(candidate => candidate.id === id);
    if (!source || pages.length >= pageLimit) return;
    const copy = clonePage(source, crypto.randomUUID(), () => crypto.randomUUID());
    commit(current => insertPage(current, view, copy, id), view);
    selectPage(copy.id);
  }

  function confirmCopyPage(mode: PageCopyMode) {
    if (!copyingPage || copyDestinationPages.length >= pageLimit) return;
    const copy = copyPageToOrientation(
      copyingPage, view, mode, copyDestinationPages, crypto.randomUUID(), () => crypto.randomUUID(),
      draft?.dashboards[view].workspace?.gap,
    );
    setCopyPageId(undefined);
    editGroup.current.active = undefined;
    setHistory(current => {
      const next = recordEdit(current, currentDraft => insertPage(currentDraft, copyTarget, copy), copyTarget);
      return next === current ? current : { ...next, view: copyTarget };
    });
    setPageSelection(current => ({ ...current, [copyTarget]: copy.id }));
    setNotice(undefined);
  }

  function requestRemovePage(id: string) {
    if (countPageLinks(pages, id)) setRemovePageId(id);
    else commit(current => removePage(current, view, id), view);
  }

  function confirmRemovePage(resolution: PageLinkResolution) {
    if (deletingPage) commit(current => removePage(current, view, deletingPage.id, resolution), view);
    setRemovePageId(undefined);
  }

  function commit(update: (draft: Draft) => Draft, editView?: ViewOrientation, group?: number) {
    setHistory(current => recordEdit(current, update, editView, group));
    setNotice(undefined);
  }

  function changeCards(update: (cards: Card[]) => Card[], group?: number) {
    commit(current => editCards(current, view, update, pageId), view, group);
  }

  function addCard(card: Card) {
    setPicker(undefined);
    if (cards.length >= cardLimit) return;
    changeCards(current => {
      if (current.length >= cardLimit) return current;
      const next = [...current, card];
      return current[0]?.rect ? arrangeCards(next, landscape) : next;
    });
    setSelectedId(card.id);
  }

  function chooseMetric(option: MetricDescriptor) {
    setPicker(undefined);
    const defaults = { label: descriptorLabel(option), color: option.color, metric: option.id, bar: option.bar };
    const nextProcess = option.id === watchedProcessMetric ? '' : undefined;
    if (picker?.mode === 'add') {
      if (cards.length >= cardLimit) return;
      const card = { id: crypto.randomUUID(), ...defaults, process: nextProcess,
        ...(option.id === navigationMetric && { navigation: defaultNavigationButton }),
      };
      addCard(card);
    } else {
      if (!pickerCard || pickerCard.metric === option.id) return;
      const previous = catalog.find(item => item.id === pickerCard.metric);
      const original = legacyCatalog.find(item => item.id === pickerCard.metric);
      updateCard(pickerCard.id, {
        metric: option.id, process: nextProcess, parts: undefined,
        label: !pickerCard.label.trim() || pickerCard.label === original?.label || (previous && pickerCard.label === descriptorLabel(previous))
          ? defaults.label : pickerCard.label,
        color: previous && pickerCard.color.toLowerCase() === previous.color.toLowerCase() ? defaults.color : pickerCard.color,
        bar: previous && pickerCard.bar === previous.bar ? defaults.bar : pickerCard.bar,
        chart: option.chartable ? pickerCard.chart : undefined,
      });
    }
    focusProcess.current = option.id === watchedProcessMetric;
  }

  function updateCard(id: string, update: Partial<Omit<Card, 'id'>>, grouped?: boolean) {
    changeCards(current => current.map(card => card.id === id ? { ...card, ...update } : card),
      grouped ? editGroup.current.active : undefined);
  }

  function removeCard(id: string) {
    const index = displayedCards.findIndex(card => card.id === id);
    setSelectedId(displayedCards[index + 1]?.id ?? displayedCards[index - 1]?.id);
    changeCards(current => current.filter(card => card.id !== id));
  }

  function reorderCard(id: string, to: number) {
    if (responsive && pageId) commit(current => moveResponsiveCard(current, view, pageId, id, to), view);
    else changeCards(current => moveCard(current, current.findIndex(card => card.id === id), to));
  }

  function setPositioned(enabled: boolean) {
    changeCards(current => enabled ? arrangeCards(current, landscape) : current.map(({ rect, ...card }) => card));
  }

  function arrange(next: Card[], changedId: string) {
    const rect = next.find(card => card.id === changedId)?.rect;
    if (rect) changeCards(current => current.map(card => card.id === changedId && card.rect ? { ...card, rect } : card));
    autosave.afterDrag();
  }

  function updateRect(id: string, key: keyof Rect, value: number) {
    changeCards(current => current.map(card => {
      if (card.id !== id || !card.rect) return card;
      const limit = key === 'w' ? 1000 - card.rect.x : key === 'h' ? 1000 - card.rect.y : 1000;
      return { ...card, rect: clampRect({ ...card.rect, [key]: Math.min(value, limit) }, card.rect) };
    }));
  }

  function canOpenOnPhone(id: string): boolean {
    return !agent?.live?.run && !previewing && !!agent && phoneScreen?.orientation === view && agent.panelVisible === true && agent.panelSession != null
      && (agent.panelProtocol ?? 0) >= panelProtocol && agent.panelPages?.[view].includes(id) === true;
  }

  async function openOnPhone(id: string) {
    if (!canOpenOnPhone(id) || !agent || agent.panelSession == null) return;
    setNotice(undefined);
    try {
      await client.openPage(agent.delivery?.applied ?? agent.layout.version, view, id, agent.panelSession);
    } catch (error) {
      setNotice({ text: errorText(error, 'Не удалось открыть страницу на телефоне.'), error: true });
    }
  }

  async function publish() {
    if (!draft || !canPublish || publishRequest.current) return;
    const sent = layoutForPublication(draft);
    const request: { latest?: Layout } = {};
    publishRequest.current = request;
    setPublishing(true);
    setNotice(undefined);
    let published = false;
    try {
      await client.publish(sent);
      published = true;
      setNotice({ text: `Опубликовано на ПК · #${sent.version + 1}`, error: false });
    } catch (error) {
      if (error instanceof AgentError && error.status === 409) {
        const latest = await client.state(AbortSignal.timeout(3000)).catch(() => null);
        if (latest && (!request.latest || latest.layout.version > request.latest.version)) request.latest = latest.layout;
        setNotice({ text: 'Версия макета изменилась. Проверьте черновик перед публикацией.', error: true });
      } else {
        setNotice({ text: errorText(error, 'Не удалось опубликовать макет.'), error: true });
      }
    } finally {
      publishRequest.current = null;
      const latest = request.latest;
      setHistory(current => {
        const observed = latest?.version === sent.version + 1 && !isDirty({ ...receiveLayout(null, sent), saved: latest });
        const confirmed = (published || observed) && current.draft
          ? { ...current, draft: confirmPublication(current.draft, sent) } : current;
        return latest ? syncHistory(confirmed, latest) : confirmed;
      });
      setPublishing(false);
    }
  }

  const paired = connected && agent?.paired;
  const pending = connected ? agent?.pending ?? null : null;

  return <div className="editor" onDrop={autosave.afterDrag}>
    <header className="editor-header">
      <div className="brand"><span className="brand-icon"><Icon name="logo" size={22} /></span><span>Phone Board</span></div>
      <div className="header-context"><Icon name="chevron" size={13} />Редактор панели</div>
      <div className="header-actions" inert={readOnly}>
        <button className="button" disabled={!draft || previewing} aria-haspopup="dialog" title="Библиотека виджетов"
          onClick={() => setPicker({ mode: 'library' })}><Icon name="grid" size={16} /><span>Виджеты</span></button>
        <button className="button" disabled={!draft || previewing || publishing} onClick={() => setPicker({mode:'packages'})}>Пакеты</button>
        <button className="button" disabled={!draft || previewing} title="История публикаций"
          onClick={() => setPicker({ mode: 'history' })}>История</button>
        <button type="button" disabled={previewing} className="button" aria-haspopup="dialog" onClick={() => setShowDiscord(true)}>
          <Icon name="headphones" size={17} /><span>Discord</span>
        </button>
        <button type="button" disabled={previewing} className={`button device-button${pending ? ' attention' : ''}`} onClick={() => setShowPairing(true)}>
          <Icon name="phone" size={17} /><span>{pending ? 'Подтвердить код' : 'Телефон'}</span>
          <span className={`status-dot${phoneOnline ? ' online' : pending ? ' pending' : ''}`} />
        </button>
        <button type="button" className="button primary-button" disabled={!canPublish} onClick={() => void publish()}>
          <Icon name="send" size={16} /><span>{publishing ? 'Публикация…' : 'Применить'}</span>
        </button>
      </div>
    </header>

    <main className="editor-main">
      <div className="workspace-heading">
        <div><h1>Панель мониторинга</h1>
          <p>Черновик · <span>{autosave.status || 'Ещё не сохранён'}</span></p>
          {connected && agent && <DeliveryStatus agent={agent}
            version={Math.max(agent.layout.version, draft?.saved.version ?? 0)}
            retry={readOnly ? undefined : () => void client.retryDelivery(agent.layout.version).catch(error =>
              setNotice({ error: true, text: errorText(error, 'Не удалось повторить доставку.') }))} />}
          {autosave.error && <div className="notice error-notice" role="alert">{autosave.error}</div>}
        </div>
        <div className="workspace-actions">
          {!widgetDraft && liveControls}
          {autosave.owner && <button className="button" disabled={!dirty || readOnly || publishing || previewing}
            onClick={() => {
              if (confirm('Вернуть макет к последней публикации? Обе библиотеки сохранятся.')) {
                commit(current => receiveLayout(null, current.saved), view);
              }
            }}>Сбросить черновик</button>}
          {draft && !autosave.owner && !autosave.disconnected && <>
            <span>Только просмотр</span>
            <button className="button primary-button" disabled={autosave.transferring} onClick={autosave.take}>Редактировать здесь</button>
          </>}
          <div className="agent-status"><span className={`status-dot${connected ? ' online' : ''}`} />
            {connected ? 'Агент на связи' : connection === 'loading' ? 'Подключение к агенту' : 'Агент недоступен'}
          </div>
          {!!monitorCatalog.length && <button type="button" className="button monitor-button" aria-haspopup="dialog"
            disabled={!draft || readOnly || previewing} onClick={() => setShowMonitoring(true)}><Icon name="activity" size={17} />Сбор данных</button>}
        </div>
      </div>

      {connected && agent?.paired && !phoneOnline && <div className="notice pairing-notice" role="status">
        <Icon name="phone" size={17} />
        {agent.layout.monitoring?.disconnected
          ? 'Телефон отключён. Сбор продолжается только для показателей «Всегда».'
          : 'Телефон отключён. Сбор показателей приостановлен до подключения.'}
      </div>}
      {phoneOnline && agent?.panelVisible === false && <div className="notice pairing-notice" role="status">
        <Icon name="phone" size={17} />
        {agent.layout.monitoring?.hidden === 'pause' ? 'Панель скрыта. Сбор показателей приостановлен.'
          : agent.layout.monitoring?.hidden === 'continue' ? 'Панель скрыта. Сбор показателей продолжается.'
          : 'Панель скрыта. Сбор продолжается только для показателей «Всегда».'}
      </div>}
      {pending && !showPairing && <div className="notice pairing-notice" role="status">
        <Icon name="phone" size={17} /><span>{pending.name || 'Телефон'} запрашивает подключение.</span>
        <button className="text-button" type="button" disabled={readOnly || previewing} onClick={() => setShowPairing(true)}>Сверить код</button>
      </div>}
      {connection === 'denied' && <div className="notice error-notice" role="alert">
        <Icon name="alert" size={17} />Откройте редактор через значок Phone Board на панели задач Windows.
      </div>}
      {connection === 'offline' && <div className="notice error-notice" role="alert">
        <Icon name="alert" size={17} />Связь с агентом потеряна. Повторяем подключение.
      </div>}
      {agent?.migrationNotice && <div className="notice warning-notice" role="status">
        <Icon name="alert" size={17} /><span>В Phone Board 0.7 аудиоспектр удалён из макета. Все страницы сохранены.</span>
        <button className="text-button" type="button" onClick={() => void client.dismissMigration().catch(() =>
          setNotice({ error: true, text: 'Не удалось закрыть уведомление. Попробуйте ещё раз.' }))}>Понятно</button>
      </div>}
      {upgradeRequired && <div className="notice pairing-notice" role="status">
        <Icon name="phone" size={17} />Обновите Phone Board на телефоне до 0.9, чтобы опубликовать этот макет.
      </div>}
      {conflict && <div className="notice error-notice" role="alert">
        <Icon name="alert" size={17} />
        Конфликт версий. Ваши правки остались в этой вкладке. Отмените конфликтующие изменения или перенесите их в новую вкладку редактора.
      </div>}
      {canPublish && emptyPageCount > 0 && <div className="notice warning-notice" role="status">
        <Icon name="alert" size={17} />
        {emptyPageCount === 1 ? 'В макете есть пустая страница. На телефоне она отобразится без карточек.'
          : `Пустых страниц в макете: ${emptyPageCount}. На телефоне они отобразятся без карточек.`}
      </div>}
      {notice && <div className={`notice${notice.error ? ' error-notice' : ' success-notice'}`} role={notice.error ? 'alert' : 'status'}>
        <Icon name={notice.error ? 'alert' : 'check'} size={17} /><span>{notice.text}</span>
        <button className="icon-button notice-close" type="button" title="Закрыть уведомление" aria-label="Закрыть уведомление" onClick={() => setNotice(undefined)}><Icon name="close" size={15} /></button>
      </div>}

      <div className="workspace" inert={readOnly}>
        <aside className="workspace-side layout-sidebar" aria-label="Дашборд" inert={previewing}>
          <div className="dashboard-editor">
            <div className="orientation-controls" role="group" aria-label="Ориентация дашборда">
              {(['portrait', 'landscape'] as const).map(option => <button type="button" key={option}
                disabled={!draft} aria-pressed={view === option}
                onClick={() => setHistory(current => ({ ...current, view: option }))}>
                <Icon name="phone" size={17} className={option === 'landscape' ? 'phone-landscape' : undefined} />
                {option === 'landscape' ? 'Горизонтальный' : 'Вертикальный'}
              </button>)}
            </div>
            <PageList key={view} pages={pages} selected={pageId} onSelect={selectPage} onAdd={createPage}
              disabled={!draft} onDuplicate={duplicatePage} onCopy={setCopyPageId}
              canOpenOnPhone={canOpenOnPhone} onOpenOnPhone={id => void openOnPhone(id)}
              copyDestinationFull={copyDestinationPages.length >= pageLimit}
              onRename={(id, name) => commit(current => renamePage(current, view, id, name), view)}
              onMove={(id, index) => commit(current => movePage(current, view, id, index), view)}
              onRemove={requestRemovePage} />
            {draft && <WorkspaceSettings key={`workspace-${view}`} settings={draft.dashboards[view].workspace}
              onChange={settings => commit(current => editDashboardWorkspace(current, view, settings), view)} />}
            {draft && <NavigationSettings settings={draft.dashboards[view].navigation}
              onChange={settings => commit(current => editDashboardNavigation(current, view, settings), view)} />}
            {draft && page && <RotationSettings key={`rotation-${view}`} rotation={draft.dashboards[view].rotation}
              transition={draft.dashboards[view].transition} page={page}
              onDashboardChange={settings => commit(current => editDashboardRotation(current, view, settings), view)}
              onTransitionChange={settings => commit(current => editDashboardTransition(current, view, settings), view)}
              onPageChange={(id, changes) => commit(current => editPageRotation(current, view, id, changes), view)} />}
          </div>
          <CardList key={pageId} cards={displayedCards} catalog={catalog} selected={active?.id} onSelect={setSelectedId}
            onAdd={() => setPicker({ mode: 'add' })} onReorder={reorderCard} disabled={!draft} />
        </aside>
        <section className="preview" aria-label="Предпросмотр">
          <div className="preview-toolbar">
            <span className="section-title"><Icon name="monitor" size={17} />Предпросмотр</span>
            <div className="preview-actions">
              <div className="history-controls" role="group" aria-label="История изменений">
                <HistoryButton direction="undo" disabled={previewing || !history.past.length} onClick={() => travel('undo')} />
                <HistoryButton direction="redo" disabled={previewing || !history.future.length} onClick={() => travel('redo')} />
              </div>
              <button type="button" className={`button${previewing ? ' primary-button' : ''}`}
                disabled={!previewing && (!draft || !pageId || publishing)} onClick={() => {
                  if (previewing) setInteractivePreview(undefined);
                  else if (draft && pageId) setInteractivePreview({ draft, view, pageId });
                }}>
                {previewing ? 'Завершить предпросмотр' : 'Интерактивный предпросмотр'}
              </button>
            </div>
          </div>
          <div className="preview-settings" inert={previewing}>
            {hasDiscord && <div className="preview-setting discord-preview-setting">
              <label><input type="checkbox" checked={demo} onChange={event => setSample(event.target.checked)} />
                Пример звонка Discord</label>
              <button type="button" className="text-button" onClick={() => setShowDiscord(true)}>
                {previewDiscord?.status === 'connected' ? 'Подключено' : 'Настроить Discord'}
              </button>
            </div>}
            <div className="preview-setting placement-setting">
              <label>Размещение
                <select disabled={!cards.length || responsive} value={positioned ? 'free' : 'auto'}
                  onChange={event => setPositioned(event.currentTarget.value === 'free')}>
                  <option value="auto">Автоматическое</option><option value="free">Свободное</option>
                </select>
              </label>
              {positioned && !responsive && <div className="placement-controls" role="group" aria-label="Сетка размещения">
                <label><input type="checkbox" checked={showGrid} onChange={event => void saveGrid({showGrid:event.currentTarget.checked,snap})} />Сетка</label>
                <label title="Шаг привязки при перемещении и изменении размера — 2,5 %">
                  <input type="checkbox" checked={snap} onChange={event => void saveGrid({showGrid,snap:event.currentTarget.checked})} />Привязка
                </label>
              </div>}
            </div>
          </div>
          <div className="preview-canvas-settings" inert={previewing}>
            {page && <PageCanvasSettings key={page.id} canvas={canvas} phoneSize={phoneCanvasSize(phoneScreen, view)}
              warnings={canvasWarnings} onChange={(changes, grouped) => commit(
                current => editPageCanvas(current, view, page.id, changes), view, grouped ? editGroup.current.active : undefined,
              )}
              onColorEditStart={() => { editGroup.current.active = ++editGroup.current.count; }}
              onColorEditEnd={() => { editGroup.current.active = undefined; }} />}
            {page && <PageAppearanceSettings key={`appearance-${page.id}`} settings={page.appearance}
              onChange={(changes, grouped) => commit(
                current => editPageAppearance(current, view, page.id, changes), view, grouped ? editGroup.current.active : undefined,
              )}
              onColorEditStart={() => { editGroup.current.active = ++editGroup.current.count; }}
              onColorEditEnd={() => { editGroup.current.active = undefined; }} />}
          </div>
          <EditorPreviewScreen view={interactivePreview?.view ?? view} phone={phoneScreen}>
            {interactivePreview ? <EditorInteractivePreview initialPageId={interactivePreview.pageId} view={interactivePreview.view}
              dashboard={interactivePreview.draft.dashboards[interactivePreview.view]}
              catalog={catalog} monitoring={previewMonitoring}
              discord={demo ? demoDiscord : previewDiscord} discordDemo={demo}
              metrics={connected ? agent?.metrics ?? null : null} media={connected ? agent?.media ?? null : null} />
              : draft && page ? <PagedDashboard key={page.id} pages={pages} pageId={page.id} onPageSelect={selectPage}
              catalog={catalog} published={publishedCards} onCanvasWarnings={warnAboutCanvas}
              workspace={draft.dashboards[view].workspace} navigation={draft.dashboards[view].navigation}
              onResponsiveReorder={responsive ? reorderCard : undefined}
              monitoring={previewMonitoring}
              discord={demo ? demoDiscord : previewDiscord} discordDemo={demo}
              metrics={connected ? agent?.metrics ?? null : null} media={connected ? agent?.media ?? null : null}
              selected={active?.id} onSelect={setSelectedId} landscape={landscape}
              onArrange={positioned ? arrange : undefined} snap={snap} showGrid={showGrid} />
              : <span className="preview-empty">{connection === 'loading' ? 'Загрузка макета…' : 'Макет недоступен'}</span>}
          </EditorPreviewScreen>
          <div className="preview-footer"><span className={`status-dot${dirty ? ' pending' : draft ? ' online' : ''}`} />
            {dirty ? 'Есть неопубликованные изменения' : draft ? 'Макет опубликован' : 'Ожидание макета'}
          </div>
        </section>
        <Inspector key={pageId} catalog={catalog} inert={previewing} pages={pages} pageId={pageId} card={active} descriptor={activeDescriptor} processInput={processInput}
          canRemove={cards.length > 0} index={activeIndex} count={cards.length} responsive={responsive}
          onRectChange={updateRect} onEditStart={() => { editGroup.current.active = ++editGroup.current.count; }}
          onEditEnd={() => { editGroup.current.active = undefined; }}
          onChooseMetric={cardId => setPicker({ mode: 'change', cardId })} onChange={updateCard} onMove={reorderCard} onRemove={removeCard} />
      </div>
    </main>
    {(autosave.owner || (autosave.disconnected && widgetDraft)) && <>
    {deletingPage && <RemoveLinkedPageDialog page={deletingPage} destinations={pages.filter(item => item !== deletingPage)}
      links={countPageLinks(pages, deletingPage.id)} onRemove={confirmRemovePage} onClose={() => setRemovePageId(undefined)} />}
    {copyingPage && <CopyPageDialog page={copyingPage} target={copyTarget} destinationPages={copyDestinationPages}
      onCopy={confirmCopyPage} onClose={() => setCopyPageId(undefined)} />}
    {draft && (picker?.mode === 'add' || picker?.mode === 'library') && <WidgetContext.Provider
      value={{media:connected ? agent?.media : null, discord:previewDiscord}}>
      <BuilderPreview.Provider value={liveControls}>
      <WidgetLibrary client={client} history={history} monitoring={previewMonitoring}
      editing={widgetDraft} setEditing={setWidgetDraft} autosave={autosave}
      busy={libraryBusy} setBusy={setLibraryBusy}
      replaceFile={(id,key) => setHistory(current => replaceResource(current,id,key))}
      planSave={widget => {
        const plan = planWidgetSave(history,widget);
        return { removed:plan.removed, apply:() => setHistory(current =>
          current === history ? plan.history : planWidgetSave(current,widget).history) };
      }}
      catalog={catalog} ready={[navigationOption, ...quickAdd]} metrics={agent?.metrics ?? null} adding={picker.mode === 'add'}
      commit={commit} onAdd={widget => addCard(widgetCard(adaptWidgetLinks(widget,pages)))} onChoose={chooseMetric} onClose={() => setPicker(undefined)} />
      </BuilderPreview.Provider>
    </WidgetContext.Provider>}
    {draft && picker?.mode === 'packages' && <Packages client={client} busy={libraryBusy} setBusy={setLibraryBusy}
      current={draft} pages={pageSelection} view={view} onImport={({layout,view,pages})=>{
        commit(d=>({...d,dashboards:layout.dashboards,monitoring:layout.monitoring}),view);
        setHistory(h=>({...h,view}));
        setPageSelection(pages);
      }}
      onClose={() => setPicker(undefined)} />}
    {picker?.mode === 'history' && <Publications client={client} commit={commit} busy={libraryBusy} setBusy={setLibraryBusy}
      onClose={() => setPicker(undefined)} />}
    {picker?.mode === 'change' && <MetricPicker catalog={quickAdd} selected={pickerCard?.metric} add={false}
      onChoose={chooseMetric} onClose={() => setPicker(undefined)} />}
    {showPairing && <PairingDialog agent={connected ? agent : null} pending={pending} paired={!!paired} online={!!phoneOnline}
      onClose={() => setShowPairing(false)} onApprove={client.approve} onRevoke={client.revoke} />}
    {showDiscord && <DiscordDialog client={client} onClose={() => setShowDiscord(false)} />}
    {showMonitoring && draft && <MonitoringDialog catalog={monitorCatalog}
      initial={draft.monitoring ?? defaultMonitoring} published={draft.saved.monitoring ?? defaultMonitoring}
      onApply={(before, monitoring) => {
        commit(current => ({ ...current, monitoring: mergeMonitoring(before, monitoring, current.monitoring) }));
      }} onClose={() => setShowMonitoring(false)} />}
    </>}
  </div>;
}

function syncHistory(history: DraftHistory, layout: Layout): DraftHistory {
  const draft = receiveLayout(history.draft, layout);
  return draft === history.draft ? history : { ...history, draft, view: history.view ?? initialView() };
}

function HistoryButton({ direction, disabled, onClick }: {
  direction: 'undo' | 'redo'; disabled: boolean; onClick: () => void;
}) {
  const undo = direction === 'undo';
  const label = undo ? 'Отменить изменение' : 'Повторить изменение';
  return <button className="icon-button" type="button" title={`${label} (${undo ? 'Ctrl+Z' : 'Ctrl+Y'})`}
    aria-label={label} aria-keyshortcuts={undo ? 'Control+Z Meta+Z' : 'Control+Y Control+Shift+Z Meta+Shift+Z'}
    disabled={disabled} onClick={onClick}>
    <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65"
      strokeLinecap="round" strokeLinejoin="round"><path d={undo ? 'm8 4-5 5 5 5M3 9h11a5 5 0 0 1 0 10h-3'
        : 'm16 4 5 5-5 5m5-5H10a5 5 0 0 0 0 10h3'} /></svg>
  </button>;
}

function errorText(error: unknown, fallback: string) {
  return error instanceof AgentError && error.message ? error.message : fallback;
}

function CardList({ cards, catalog, selected, onSelect, onAdd, onReorder, disabled }: {
  cards: Card[]; catalog: MetricDescriptor[]; selected?: string; onSelect: (id: string) => void;
  onAdd: () => void; onReorder: (id: string, index: number) => void; disabled: boolean;
}) {
  const [dragId, setDragId] = useState<string>();
  const [dragTarget, setDragTarget] = useState<string>();
  const closeDrag = () => { setDragId(undefined); setDragTarget(undefined); };

  return <section className="cards-panel" aria-labelledby="cards-title">
    <div className="side-heading"><h2 className="section-title" id="cards-title"><Icon name="grid" size={17} />Карточки</h2><span className="card-count">{cards.length} / {cardLimit}</span></div>
    <ul className="card-list">
      {cards.map((card, index) => <li key={card.id} draggable
        className={`${selected === card.id ? 'selected' : ''}${dragTarget === card.id && dragId !== card.id ? ' drag-target' : ''}`}
        onDragStart={event => {
          setDragId(card.id);
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('text/plain', card.id);
        }} onDragEnd={closeDrag}
        onDragOver={event => {
          if (!dragId) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'move';
          setDragTarget(card.id);
        }} onDrop={event => {
          if (!dragId) return;
          event.preventDefault();
          onReorder(dragId, index);
          closeDrag();
        }}>
        <button type="button" className="card-option" onClick={() => onSelect(card.id)} aria-pressed={selected === card.id}>
          <Icon name={metricIcon(card.metric)} size={17} className="list-metric" style={{ color: card.color }} />
          <span>{card.label || catalog.find(item => item.id === card.metric)?.label || card.metric}
            {card.process && <span className="list-process">{card.process}</span>}
          </span><Icon name="grip" size={15} className="grip" />
        </button>
      </li>)}
    </ul>
    <button type="button" className="button add-button" disabled={disabled || cards.length >= cardLimit}
      aria-haspopup="dialog" onClick={onAdd}><Icon name="plus" size={17} />Добавить карточку</button>
  </section>;
}

function Inspector({ card, catalog, descriptor, pages, pageId, processInput, inert, canRemove, index, count, responsive, onChooseMetric, onChange,
  onRectChange, onEditStart, onEditEnd, onMove, onRemove }: {
  card?: Card; catalog: MetricDescriptor[]; descriptor?: MetricDescriptor; pages: Page[]; pageId?: string; processInput: Ref<HTMLInputElement>;
  inert: boolean; canRemove: boolean; index: number; count: number; responsive: boolean; onChooseMetric: (id: string) => void;
  onChange: (id: string, update: Partial<Omit<Card, 'id'>>, grouped?: boolean) => void;
  onRectChange: (id: string, key: keyof Rect, value: number) => void;
  onEditStart: () => void; onEditEnd: () => void;
  onMove: (id: string, index: number) => void; onRemove: (id: string) => void;
}) {
  const showRect = !responsive && !!card?.rect;
  const name = card?.process ?? '';
  const invalidName = !isProcessName(name);
  return <section className="workspace-side inspector" aria-labelledby="inspector-title" inert={inert}>
    <div className="side-heading"><h2 className="section-title" id="inspector-title"><Icon name="tune" size={17} />Настройки</h2></div>
    {!card ? <p className="inspector-empty">Выберите карточку</p> : <>
      {card.widget ? <CardParameters card={card} catalog={catalog} onChange={overrides => onChange(card.id, { overrides })} /> : <>
      <label className="field">Название
        <input type="text" value={card.label} maxLength={32} onFocus={onEditStart} onBlur={onEditEnd}
          onChange={event => onChange(card.id, { label: event.target.value }, true)}
          placeholder={descriptor?.label ?? card.metric} aria-invalid={!card.label.trim()}
          aria-describedby={card.label.trim() ? undefined : 'label-error'} />
        {!card.label.trim() && <span id="label-error" className="field-error">Введите название карточки.</span>}
      </label>
      {card.navigation ? <NavigationCardFields button={card.navigation} pages={pages} pageId={pageId}
        onChange={navigation => onChange(card.id, { navigation })} />
        : <div className="field"><span id="metric-field-label">Показатель</span>
        <button className="source-button" type="button" aria-haspopup="dialog" aria-labelledby="metric-field-label metric-field-value"
          onClick={() => onChooseMetric(card.id)}>
          <Icon name={metricIcon(card.metric, descriptor?.group)} size={17} style={{ color: descriptor?.color ?? card.color }} />
          <span id="metric-field-value">{descriptor?.label ?? card.metric}</span>
          <Icon name="down" size={14} />
        </button>
      </div>}
      {card.metric === 'discord.voice' && <DiscordPartsEditor parts={card.parts}
        onChange={parts => onChange(card.id, { parts })} />}
      {card.metric === watchedProcessMetric && <label className="field">Имя процесса
        <input type="text" ref={processInput} value={name} placeholder="chrome.exe" autoComplete="off" spellCheck={false}
          onFocus={onEditStart} onBlur={onEditEnd} aria-invalid={invalidName} aria-describedby="process-hint"
          onChange={event => onChange(card.id, { process: event.target.value }, true)} />
        <span id="process-hint" className={invalidName ? 'field-error' : 'field-hint'}>
          {invalidName && name ? 'Введите имя файла без пути и пробелов по краям. До 80 символов.' : 'Укажите имя файла, например chrome.exe.'}
        </span>
      </label>}
      <fieldset className="color-field">
        <legend>Цвет</legend>
        <div className="color-options">
          {colors.map(color => <button key={color} type="button" title={color} aria-label={`Цвет ${color}`}
            aria-pressed={color.toLowerCase() === card.color.toLowerCase()} className="color-option"
            style={{ '--swatch': color } as CSSProperties} onClick={() => onChange(card.id, { color })}>
            {color.toLowerCase() === card.color.toLowerCase() && <Icon name="check" size={14} />}
          </button>)}
          <label className="custom-color" title="Свой цвет" style={{ '--swatch': card.color } as CSSProperties}>
            <Icon name="plus" size={15} /><input type="color" aria-label="Свой цвет" value={card.color}
              onFocus={onEditStart} onBlur={onEditEnd} onChange={event => onChange(card.id, { color: event.target.value }, true)} />
          </label>
        </div>
      </fieldset>
      {descriptor?.bar && <label className="toggle-row">Шкала показателя<input type="checkbox" checked={card.bar}
        onChange={event => onChange(card.id, { bar: event.target.checked })} /><span className="toggle" aria-hidden="true" /></label>}
      {descriptor?.chartable && <label className="toggle-row">График истории<input type="checkbox" checked={!!card.chart}
        onChange={event => onChange(card.id, { chart: event.target.checked })} /><span className="toggle" aria-hidden="true" /></label>}
      </>}
      {!responsive && card.rect && <RectInspector key={card.id} rect={card.rect} onChange={(key, value) => onRectChange(card.id, key, value)} />}
      <div className="reorder-row"><span>{showRect ? 'Слой' : 'Порядок'}</span><div>
        <button type="button" className="icon-button" title={showRect ? 'На слой назад' : 'Переместить выше'}
          aria-label={showRect ? 'На слой назад' : 'Переместить выше'} disabled={index <= 0}
          onClick={() => onMove(card.id, index - 1)}><Icon name="arrowUp" size={16} /></button>
        <button type="button" className="icon-button" title={showRect ? 'На слой вперёд' : 'Переместить ниже'}
          aria-label={showRect ? 'На слой вперёд' : 'Переместить ниже'} disabled={index >= count - 1}
          onClick={() => onMove(card.id, index + 1)}><Icon name="arrowDown" size={16} /></button>
      </div></div>
      <button type="button" className="button delete-button" disabled={!canRemove}
        onClick={() => onRemove(card.id)}><Icon name="trash" size={17} />Удалить карточку</button>
    </>}
  </section>;
}

function RectInspector({ rect, onChange }: { rect: Rect; onChange: (key: keyof Rect, value: number) => void }) {
  return <fieldset className="rect-field">
    <legend>Положение и размер</legend>
    <div className="rect-fields">
      <RectInput label="Слева, %" value={rect.x} max={1000 - rect.w} onCommit={value => onChange('x', value)} />
      <RectInput label="Сверху, %" value={rect.y} max={1000 - rect.h} onCommit={value => onChange('y', value)} />
      <RectInput label="Ширина, %" value={rect.w} min={Math.min(150, rect.w)} max={1000 - rect.x} onCommit={value => onChange('w', value)} />
      <RectInput label="Высота, %" value={rect.h} min={Math.min(150, rect.h)} max={1000 - rect.y} onCommit={value => onChange('h', value)} />
    </div>
  </fieldset>;
}

function RectInput({ label, value, min = 0, max, onCommit }: {
  label: string; value: number; min?: number; max: number; onCommit: (value: number) => void;
}) {
  const [input, setInput] = useState<string>();
  return <label className="field">{label}
    <input type="number" inputMode="decimal" min={min / 10} max={max / 10} step={0.1} value={input ?? value / 10}
      onChange={event => setInput(event.currentTarget.value)} onBlur={() => {
        if (input && Number.isFinite(Number(input))) onCommit(Math.round(Number(input) * 10));
        setInput(undefined);
      }} onKeyDown={event => {
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'Escape') setInput(undefined);
      }} />
  </label>;
}

function MetricPicker({ catalog, selected, add, onChoose, onClose }: {
  catalog: MetricDescriptor[]; selected?: string; add: boolean;
  onChoose: (metric: MetricDescriptor) => void; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');

  useEffect(() => {
    dialog.current?.showModal();
    search.current?.focus();
  }, []);

  const terms = query.trim().toLocaleLowerCase('ru-RU').split(/\s+/);
  const groups = new Map<string, MetricDescriptor[]>();
  for (const option of catalog) {
    const group = metricGroupLabel(option.group);
    const alias = option.group === 'Discord' ? 'дискорд' : '';
    const haystack = `${option.label} ${option.id} ${option.group} ${group} ${alias}`.toLocaleLowerCase('ru-RU');
    if (!terms.every(term => haystack.includes(term))) continue;
    const options = groups.get(group);
    if (options) options.push(option);
    else groups.set(group, [option]);
  }

  return <dialog className="catalog-dialog" ref={dialog} onClose={onClose} aria-labelledby="catalog-title">
    <div className="catalog-header">
      <h2 id="catalog-title">{add ? 'Добавить карточку' : 'Выбрать показатель'}</h2>
      <button type="button" className="icon-button" aria-label="Закрыть" onClick={() => dialog.current?.close()}><Icon name="close" /></button>
    </div>
    <label className="catalog-search">
      <Icon name="search" size={18} />
      <input ref={search} type="search" value={query} placeholder="Поиск показателей" aria-label="Поиск показателей"
        onChange={event => setQuery(event.target.value)} />
    </label>
    <div className="catalog-groups">
      {Array.from(groups, ([group, options]) => <section className="catalog-group" aria-label={group} key={group}>
        <h3>{group}</h3>
        <div className="catalog-options">
          {options.map(option => <button type="button" className="catalog-option" key={option.id}
            aria-pressed={add ? undefined : option.id === selected} onClick={() => {
              dialog.current?.close();
              onChoose(option);
            }}>
            <span className="catalog-icon" style={{ '--swatch': option.color } as CSSProperties}>
              <Icon name={metricIcon(option.id, option.group)} size={18} />
            </span>
            <span>{option.label}</span>
            {option.id === selected && <Icon name="check" size={16} className="catalog-check" />}
          </button>)}
        </div>
      </section>)}
      {!groups.size && <p className="catalog-empty" role="status">Показатели не найдены.</p>}
    </div>
  </dialog>;
}

type SavedScreen = NonNullable<AgentState['panelSettings']>;
function ScreenSettings({saved, online}: {saved: SavedScreen; online: boolean}) {
  const [local, setLocal] = useState(saved);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const current = saved.revision >= local.revision ? saved : local;
  const [pending,setPending] = useState<SavedScreen['values']>();
  const v = pending ?? current.values;
  async function change(patch: Partial<typeof v>) {
    setBusy(true);
    setError('');
    setPending({...v,...patch});
    try { setLocal(await client.panelSettings({...v,...patch})); }
    catch (e) { setError(errorText(e, 'Не удалось сохранить настройки экрана на ПК.')); }
    finally { setBusy(false); setPending(undefined); }
  }
  function toggle(key: 'fullscreen'|'keepOn'|'oled'|'dim',label:string) {
    return <label><input type="checkbox" disabled={busy} checked={v[key]}
      onChange={e=>void change({[key]:e.target.checked})}/>{label}</label>;
  }
  function number(key: 'brightness'|'releaseSeconds'|'dimLevel'|'dimMinutes',label:string,min:number,max:number) {
    return <label className="screen-number">{label}
      <input type="number" min={min} max={max} required key={v[key]} defaultValue={v[key] ?? ''}
        readOnly={busy} onKeyDown={e=>{if(e.key==='Enter') e.currentTarget.blur();}}
        onBlur={e=>{
          const field=e.currentTarget;
          if (!field.checkValidity()) {
            setError(label+' · Введите целое число от '+min+' до '+max);
            field.value=String(v[key]);
          } else if (field.valueAsNumber!==v[key]) void change({[key]:field.valueAsNumber});
        }}/>
    </label>;
  }
  return <div className="screen-settings">
    <label className="screen-number">Поворот телефона
      <select disabled={busy} value={v.orientation} onChange={e=>void change({orientation:e.target.value as Orientation})}>
        {Object.entries(orientations).map(([value,label])=><option key={value} value={value}>{label}</option>)}
      </select>
    </label>
    {current.publishedRotation && current.publishedRotation !== v.orientation &&
      <button className="text-button" disabled={busy} onClick={()=>void change({orientation:current.publishedRotation!})}>
        Взять поворот публикации 0.8 · {orientations[current.publishedRotation]}
      </button>}
    <label><input type="checkbox" disabled={busy} checked={v.brightness===null}
      onChange={e=>void change({brightness:e.target.checked ? null : 50})}/>Системная яркость</label>
    {v.brightness!==null && number('brightness','Яркость окна, %',1,100)}
    {toggle('fullscreen','Полноэкранный режим')}
    {toggle('keepOn','Удерживать экран включённым при связи')}
    {v.keepOn && number('releaseSeconds','После потери связи, с',0,86400)}
    {toggle('oled','Защита OLED')}
    {v.oled && <p>Смещение на 2 пикселя каждую минуту. { !v.dim &&
      <button className="text-button" disabled={busy} onClick={()=>void change({dim:true})}>Включить затемнение</button>}</p>}
    {toggle('dim','Затемнять после бездействия')}
    {v.dim && <>
      {number('dimMinutes','Без касаний, мин',1,1440)}
      {number('dimLevel','Затемнять до, %',1,100)}
      <p>Первое касание только возвращает яркость.</p>
    </>}
    {error ? <p role="alert">{error}</p> : busy ? <p role="status">Сохранение на ПК…</p>
      : online && current.error ? <p role="alert">Сохранено на ПК · {current.error}
        <button className="text-button" onClick={()=>void change({})}>Повторить</button></p>
      : <p role="status">Сохранено на ПК · {!online ? 'Ожидание подключения' :
        current.applied ? 'Применено на телефоне' : 'Ожидание подтверждения'}</p>}
  </div>;
}

const phoneSections = [
  ['connection', 'Подключение'], ['screen', 'Экран'], ['behavior', 'Поведение панели'], ['app', 'Приложение'], ['windows', 'Windows'],
  ['storage','Хранилище'],
] as const;

function remainingChanges(phone?: PhoneStatus | null) {
  return [phone?.pinned && 'закрепление приложения', phone?.home && 'главный экран',
    phone?.screensaver && 'заставку',phone?.charging && 'удержание при зарядке'].filter(Boolean).join(', ');
}

type PhoneAction = 'pin'|'home'|'power';
export function PhoneRecovery({behavior, busy, restore}: {
  behavior: AgentState['behavior']; busy: boolean; restore: (action: PhoneAction)=>void;
}) {
  const actual = behavior?.actual;
  const remaining = remainingChanges(actual);
  const disabled = !behavior?.available || busy;
  return <>
    {remaining && <p>Осталось восстановить — {remaining}.</p>}
    {!behavior?.available && remaining && <p>Подключите этот телефон или верните параметры вручную в Android.</p>}
    {actual?.pinned && <button className="button dialog-action" disabled={disabled}
      onClick={()=>restore('pin')}>Открепить приложение</button>}
    {actual?.home && <button className="button dialog-action" disabled={disabled}
      onClick={()=>restore('home')}>Выбрать прежний главный экран</button>}
    {(actual?.charging || actual?.screensaver) && <button className="button dialog-action" disabled={disabled}
      onClick={()=>restore('power')}>Восстановить питание</button>}
    {behavior?.error && <p role="alert">{behavior.error}</p>}
  </>;
}

function PairingDialog({ agent, pending, paired, online, onClose, onApprove, onRevoke }: {
  agent: AgentState | null; pending: AgentState['pending']; paired: boolean; online: boolean;
  onClose: () => void; onApprove: (code: string) => Promise<unknown>; onRevoke: () => Promise<unknown>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [section, setSection] = useState<typeof phoneSections[number][0]>('connection');
  const [manual, setManual] = useState(false);
  const device = agent?.usb?.device;
  const target = section === 'app' && device ? device.serial + ':' + device.transport : section;
  const [selection, setSelection] = useState<{target: string; file: File}>();
  const apk = selection?.target === target ? selection.file : undefined;
  const [report, setReport] = useState<{target: string; text: string}>();
  const message = report?.target === target ? report.text : '';
  const setMessage = (text: string) => setReport({target, text});
  useEffect(() => { setSelection(undefined); }, [target]);
  const [windows, setWindows] = useState(agent?.windows);
  const savedWindows = agent?.windows;
  useEffect(() => setWindows(savedWindows), [savedWindows?.autostart,savedWindows?.openEditor,
    savedWindows?.sleepOnLock,savedWindows?.wakeOnUnlock]);
  const [settings, setSettings] = useState(agent?.usbSettings);
  const [revoking,setRevoking] = useState(false);
  const behavior = agent?.behavior;
  const actual = behavior?.actual;
  const remaining = remainingChanges(actual);
  const session = agent?.panelSession;
  const available = !!session && behavior?.available;
  function changeBehavior(action: PhoneAction, enable: boolean, restore = false) {
    if (!session || !available) return;
    const prompt = action === 'power' ? 'Отключить заставку Android и удерживать экран при зарядке во всех приложениях на этом телефоне через ADB?'
      : action === 'pin' ? 'Запросить закрепление приложения на этом телефоне?'
      : 'Перейти к выбору Phone Board главным экраном на этом телефоне?';
    if (enable && !window.confirm(prompt)) return;
    void perform(()=>client.behavior(session,action,enable,restore),action==='power' ? '' : 'Проверьте результат на телефоне.');
  }
  useEffect(()=>{ if (!paired) setRevoking(false); },[paired]);
  useEffect(() => { if (pending) setSection('connection'); }, [pending?.code]);
  useEffect(() => { setSettings(agent?.usbSettings); }, [agent?.usbSettings?.autoOpen, agent?.usbSettings?.wake]);

  function changeSettings(next: NonNullable<typeof settings>) {
    setSettings(next);
    void perform(async () => {
      try { await client.usbSettings(next); }
      catch (error) { setSettings(agent?.usbSettings); throw error; }
    }, 'Сохранено на ПК');
  }

  useEffect(() => { dialog.current?.showModal(); }, []);

  async function perform(action: () => Promise<unknown>, success: string) {
    setBusy(true);
    setMessage('');
    try {
      await action();
      setMessage(success);
    } catch (error) {
      setMessage(errorText(error, 'Не удалось выполнить действие.'));
    } finally {
      setBusy(false);
    }
  }

  return <dialog className="pair-dialog" ref={dialog} onClose={onClose} aria-labelledby="pair-title">
    <div className="dialog-header">
      <div className="dialog-icon"><Icon name="phone" size={23} /></div>
      <button type="button" className="icon-button" aria-label="Закрыть" onClick={() => dialog.current?.close()}><Icon name="close" /></button>
    </div>
    <h2 id="pair-title">Подключение телефона</h2>
    <div className="phone-sections">
      {phoneSections.map(([id,name]) =>
        <button key={id} type="button" className="button" disabled={busy} aria-pressed={section === id}
          onClick={() => { setSection(id); setMessage(''); }}>{name}</button>)}
    </div>
    {section === 'storage' ? <Storage client={client} busy={busy} perform={perform}>
      <PhoneRecovery behavior={behavior} busy={busy} restore={action=>changeBehavior(action,false,true)}/>
    </Storage>
    : section === 'screen' ? agent?.panelSettings && <ScreenSettings saved={agent.panelSettings} online={online} />
    : section === 'windows' ? windows && <>
      {([
        ['autostart','Запускать при входе в Windows'],
        ['openEditor','Открывать редактор при автозапуске'],
        ['sleepOnLock','Гасить экран при блокировке Windows'],
        ['wakeOnUnlock','Пробуждать при разблокировке Windows'],
      ] as const).map(([key,label]) =>
        <label key={key}><input type="checkbox" disabled={busy || !agent || (key==='openEditor' && !windows.autostart)}
          checked={windows[key]} onChange={e => {
            const next = {...windows,[key]:e.target.checked};
            void perform(async () => {
              await client.windows(next);
              setWindows(next);
            }, 'Сохранено на ПК');
          }}/>{label}</label>)}
      <p>При входе агент появляется в трее. Ручной запуск всегда открывает редактор.</p>
      <p>Для управления экраном нужен привязанный телефон по USB. Пробуждение не снимает блокировку Android.</p>
    </> : section === 'app' ? <>
      <p>Если панель 0.8 просит обновить агент, а на ПК уже стоит 0.9, обновите APK до 0.9.</p>
      <p>Для новой установки или обновления Phone Board выберите PhoneBoard-debug.apk. Для прежнего Phone Box нужен PhoneBoard-PhoneBox-upgrade-debug.apk с той же подписью.</p>
      {device ? <>
        <p>Телефон по USB · <strong>{device.serial}</strong></p>
        {apk ? <>
          <p>Установить <strong>{apk.name}</strong> на этот телефон? При обновлении Android сохранит данные приложения. Используйте APK из доверенного источника.</p>
          <button className="button primary-button dialog-action" disabled={busy} onClick={() => void perform(async () => {
            await client.installApk(device,apk);
            setSelection(undefined);
          }, 'APK установлен. Откройте панель на телефоне или из трея.')}>
            {busy ? 'Проверьте запрос на телефоне…' : 'Подтвердить установку'}</button>
          <button className="button dialog-action" disabled={busy} onClick={() => setSelection(undefined)}>Отмена</button>
        </> : <label className="button dialog-action apk-picker">Выбрать APK
          <input key={target} type="file" accept=".apk" disabled={busy} onChange={e => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (!file) return;
            if (file.size > 64 * 1024 * 1024) { setMessage('Размер APK больше 64 МиБ.'); return; }
            setMessage('');
            setSelection({target, file});
          }} />
        </label>}
      </> : <p>{agent?.adb} Проверьте раздел «Подключение».</p>}
      <p>Для ручной установки откройте APK на телефоне. Не удаляйте прежнюю панель, чтобы сохранить привязку.</p>
    </> : section === 'behavior' ? settings && <>
      <label><input type="checkbox" disabled={busy || !agent} checked={settings.autoOpen}
        onChange={e => changeSettings({...settings,autoOpen:e.target.checked})}/>Открывать при подключении USB</label>
      <p>Если выключено, запустите панель на телефоне или из трея. Уже открытая панель подключится сама.</p>
      <label><input type="checkbox" disabled={busy || !agent} checked={settings.wake}
        onChange={e => changeSettings({...settings,wake:e.target.checked})}/>Пробуждать и разблокировать</label>
      <p>При запуске по USB экран включится. Простое смахивание можно пропустить. PIN-код, пароль или графический ключ вводите на телефоне.</p>
      {behavior && <>
        {behavior.review && <p>Пересмотрите сохранённые настройки и подтвердите нужные действия для этого телефона.</p>}
        <p>Флажки показывают предпочтения на ПК. Подтверждайте системные изменения отдельно для каждого телефона.</p>
        {!available && <p>Подключите телефон и откройте обновлённую панель.</p>}
        {([['pin','Закреплять приложение',actual?.pinned,'Приложение закреплено','Приложение не закреплено'],
          ['home','Использовать как главный экран',actual?.home,'Главный экран — Phone Board','Выбран другой главный экран']] as const)
          .map(([key,label,active,yes,no])=><div key={key}>
            <label><input type="checkbox" checked={behavior[key]} disabled={busy || !available}
              onChange={e=>changeBehavior(key,e.target.checked)}/>{label}</label>
            {available && <p>{active ? yes : no}</p>}
            {available && behavior[key] !== active && <button className="button dialog-action" disabled={busy}
              onClick={()=>changeBehavior(key,behavior[key])}>{key==='pin' ? (active?'Открепить приложение':'Запросить закрепление') : 'Выбрать главный экран'}</button>}
          </div>)}
        <p>Для открепления следуйте подсказке Android. Чтобы вернуть прежний главный экран, выберите его в настройках Android.</p>
        <label><input type="checkbox" disabled={!available || busy} checked={behavior.power}
          onChange={e=>changeBehavior('power',e.target.checked)}/>Не выключать экран при зарядке</label>
        <p>Меняет заставку и питание во всех приложениях. Удержание в окне панели настраивается отдельно.</p>
        {available && <p>{actual?.power == null ? 'Питание не подтверждено. Проверьте ADB.'
          : actual.power ? 'При проверке экран удерживался, заставка отключена.' : 'При проверке режим питания был выключен или применён частично.'}</p>}
        {available && behavior.power && !actual?.power && !(actual?.charging || actual?.screensaver) &&
          <button className="button dialog-action" disabled={busy} onClick={()=>changeBehavior('power',true)}>Применить питание</button>}
        {(actual?.charging || actual?.screensaver) && <button className="button dialog-action" disabled={busy || !available}
          onClick={()=>changeBehavior('power',false)}>Восстановить питание</button>}
        {behavior.error && <p role="alert">{behavior.error}</p>}
      </>}
    </> : <>
    {pending ? <>
      <p>Сверьте этот код с кодом в приложении Phone Board на телефоне и подтвердите, если они совпадают.</p>
      <div className="pair-code" aria-label={`Код ${pending.code}`}>{pending.code}</div>
      {pending.name && <p className="phone-name">{pending.name}</p>}
      <button type="button" className="button primary-button dialog-action" disabled={busy}
        onClick={() => void perform(() => onApprove(pending.code), 'Телефон подтверждён.')}><Icon name="check" />Коды совпадают</button>
    </> : paired ? <>
      <p>{online ? 'Телефон подключён. Опубликованный макет отображается в приложении.' : 'Телефон привязан. Подключите его по USB и откройте приложение Phone Board.'}</p>
      {behavior?.review && <p>Пересмотрите настройки в разделе «Поведение панели».</p>}
      {revoking ? <>
        <p>Перед отвязкой верните системные настройки телефона. Предпочтения на ПК сохранятся.</p>
        <PhoneRecovery behavior={behavior} busy={busy} restore={action=>changeBehavior(action,false,true)}/>
        <button className="button dialog-action revoke-button" disabled={busy}
          onClick={() => void perform(onRevoke, 'Привязка удалена.')}>{remaining.length ? 'Отвязать без восстановления' : 'Подтвердить отвязку'}</button>
        <button className="button dialog-action" disabled={busy} onClick={()=>setRevoking(false)}>Отмена</button>
      </> : <button type="button" className="button dialog-action revoke-button" disabled={busy}
        onClick={() => setRevoking(true)}>Отвязать телефон</button>}
    </> : <p>{agent ? 'Подключите телефон к ПК по USB и откройте на нём приложение Phone Board. Когда телефон запросит подключение, здесь появится код.' : 'Подключение станет доступно, когда агент будет на связи.'}</p>}
    {agent?.adb && <div className="adb-status"><Icon name="plug" size={16} /><span>ADB</span><span>{agent.adb}</span></div>}
    {agent?.usb?.missing && (manual ? <>
      <p>Установите Platform Tools в Android SDK (ANDROID_HOME или ANDROID_SDK_ROOT). Агент повторяет поиск каждые 10 секунд.</p>
      <button className="button dialog-action" onClick={() => setManual(false)}>Вернуться к загрузке</button>
    </> : <>
      <p>Загрузить Android SDK Platform Tools с сайта Google в папку Phone Board? Системный PATH не изменится.</p>
      <p><a href="https://developer.android.com/tools/releases/platform-tools" target="_blank" rel="noreferrer">Условия Android SDK и ручная установка</a></p>
      <button className="button primary-button dialog-action" disabled={busy}
        onClick={() => void perform(client.prepareUsb,'Инструменты готовы. Проверяем USB…')}>
        {busy ? 'Загрузка…' : 'Принять условия и загрузить'}</button>
      <button className="button dialog-action" disabled={busy} onClick={() => setManual(true)}>Не сейчас</button>
    </>)}
    </>}
    {(section==='connection' || section==='behavior' || section==='storage') && behavior?.previous.map(({label,actual})=>
      <p key={label}>Прежний телефон {label}. По последней проверке осталось восстановить — {remainingChanges(actual)}.
        Верните параметры вручную или снова привяжите этот телефон.</p>)}
    {message && <p className="dialog-message" role="status">{message}</p>}
  </dialog>;
}

createRoot(document.getElementById('root')!).render(<ResourceLoader.Provider value={client.resource}><Editor /></ResourceLoader.Provider>);
