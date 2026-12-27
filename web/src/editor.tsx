import { useEffect, useMemo, useRef, useState, type CSSProperties, type Ref } from 'react';
import { createRoot } from 'react-dom/client';
import { AgentError, agentClient, getEditorToken } from './agent';
import { Dashboard } from './dashboard';
import { Icon, metricIcon } from './icons';
import {
  cardLimit, colors, confirmPublication, descriptorLabel, isDirty, isLayout, isProcessName, legacyCatalog,
  moveCard, receiveLayout, watchedProcessMetric, type AgentState, type Card, type Draft, type MetricDescriptor,
} from './model';
import './editor.css';

const token = getEditorToken();

function Editor() {
  const client = useMemo(() => agentClient(token), []);
  const [agent, setAgent] = useState<AgentState | null>(null);
  const [connection, setConnection] = useState<'loading' | 'ready' | 'offline' | 'denied'>(token ? 'loading' : 'denied');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [selectedId, setSelectedId] = useState<string>();
  const [view, setView] = useState<'portrait' | 'landscape'>('portrait');
  const [showPairing, setShowPairing] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error: boolean }>();
  const [picker, setPicker] = useState<{ mode: 'add' } | { mode: 'change'; cardId: string }>();
  const processInput = useRef<HTMLInputElement>(null);
  const focusProcess = useRef(false);

  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    let timer: number;

    async function poll() {
      try {
        const next = await client.state(controller.signal);
        if (controller.signal.aborted) return;
        setAgent(next);
        setDraft(previous => receiveLayout(previous, next.layout));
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
  }, [client]);

  const cards = draft?.cards ?? [];
  const catalog = agent?.catalog ?? legacyCatalog;
  const active = cards.find(card => card.id === selectedId) ?? cards[0];
  const activeIndex = cards.indexOf(active);
  const activeDescriptor = catalog.find(item => item.id === active?.metric);
  const pickerCard = picker?.mode === 'change' ? cards.find(card => card.id === picker.cardId) : undefined;
  const connected = connection === 'ready';
  const phoneOnline = connected && agent?.connected;
  const upgradeRequired = phoneOnline && agent?.panelProtocol === 1
    && cards.some(card => !legacyCatalog.some(item => item.id === card.metric));
  const dirty = !!draft && isDirty(draft);
  const canPublish = !!draft && dirty && connected && !publishing && !upgradeRequired
    && isLayout({ version: draft.saved.version, cards });

  useEffect(() => {
    if (picker || !focusProcess.current) return;
    focusProcess.current = false;
    processInput.current?.focus();
  }, [picker]);

  function changeCards(update: (cards: Card[]) => Card[]) {
    setDraft(current => current && { ...current, cards: update(current.cards) });
    setNotice(undefined);
  }

  function chooseMetric(option: MetricDescriptor) {
    setPicker(undefined);
    const defaults = { label: descriptorLabel(option), color: option.color, metric: option.id, bar: option.bar };
    const nextProcess = option.id === watchedProcessMetric ? '' : undefined;
    if (picker?.mode === 'add') {
      if (cards.length >= cardLimit) return;
      const card = { id: crypto.randomUUID(), ...defaults, process: nextProcess };
      changeCards(current => current.length < cardLimit ? [...current, card] : current);
      setSelectedId(card.id);
    } else {
      if (!pickerCard || pickerCard.metric === option.id) return;
      const previous = catalog.find(item => item.id === pickerCard.metric);
      const original = legacyCatalog.find(item => item.id === pickerCard.metric);
      updateCard(pickerCard.id, {
        metric: option.id, process: nextProcess,
        label: !pickerCard.label.trim() || pickerCard.label === original?.label || (previous && pickerCard.label === descriptorLabel(previous))
          ? defaults.label : pickerCard.label,
        color: previous && pickerCard.color.toLowerCase() === previous.color.toLowerCase() ? defaults.color : pickerCard.color,
        bar: previous && pickerCard.bar === previous.bar ? defaults.bar : pickerCard.bar,
      });
    }
    focusProcess.current = option.id === watchedProcessMetric;
  }

  function updateCard(id: string, update: Partial<Omit<Card, 'id'>>) {
    changeCards(current => current.map(card => card.id === id ? { ...card, ...update } : card));
  }

  function removeCard(id: string) {
    if (cards.length <= 1) return;
    const index = cards.findIndex(card => card.id === id);
    setSelectedId(cards[index + 1]?.id ?? cards[index - 1]?.id);
    changeCards(current => current.length > 1 ? current.filter(card => card.id !== id) : current);
  }

  function reorderCard(id: string, to: number) {
    changeCards(current => moveCard(current, current.findIndex(card => card.id === id), to));
  }

  async function publish() {
    if (!draft || !canPublish) return;
    const sent = { version: draft.saved.version, cards: draft.cards };
    setPublishing(true);
    setNotice(undefined);
    try {
      await client.publish(sent);
      setDraft(current => current && confirmPublication(current, sent));
      setNotice({ text: 'Макет опубликован', error: false });
    } catch (error) {
      if (error instanceof AgentError && error.status === 409) {
        const latest = await client.state(AbortSignal.timeout(3000)).catch(() => null);
        if (latest) setDraft(current => receiveLayout(current, latest.layout));
        setNotice({ text: 'Версия макета изменилась. Ваши правки сохранены в редакторе. Попробуйте опубликовать ещё раз.', error: true });
      } else {
        setNotice({ text: errorText(error, 'Не удалось опубликовать макет.'), error: true });
      }
    } finally {
      setPublishing(false);
    }
  }

  const paired = connected && agent?.paired;
  const pending = connected ? agent?.pending ?? null : null;

  return <div className="editor">
    <header className="editor-header">
      <div className="brand"><span className="brand-icon"><Icon name="logo" size={22} /></span><span>Phone Box</span></div>
      <div className="header-context"><Icon name="chevron" size={13} />Редактор панели</div>
      <div className="header-actions">
        <button type="button" className={`button device-button${pending ? ' attention' : ''}`} onClick={() => setShowPairing(true)}>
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
        <div><h1>Панель мониторинга</h1><p>Настройте экран с показателями ПК для телефона.</p></div>
        <div className="agent-status"><span className={`status-dot${connected ? ' online' : ''}`} />
          {connected ? 'Агент на связи' : connection === 'loading' ? 'Подключение к агенту' : 'Агент недоступен'}
        </div>
      </div>

      {pending && !showPairing && <div className="notice pairing-notice" role="status">
        <Icon name="phone" size={17} /><span>{pending.name || 'Телефон'} запрашивает подключение.</span>
        <button className="text-button" type="button" onClick={() => setShowPairing(true)}>Сверить код</button>
      </div>}
      {connection === 'denied' && <div className="notice error-notice" role="alert">
        <Icon name="alert" size={17} />Откройте редактор через значок Phone Box на панели задач Windows.
      </div>}
      {connection === 'offline' && <div className="notice error-notice" role="alert">
        <Icon name="alert" size={17} />Связь с агентом потеряна. Повторяем подключение.
      </div>}
      {upgradeRequired && <div className="notice pairing-notice" role="status">
        <Icon name="phone" size={17} />Обновите Phone Box на телефоне, чтобы опубликовать макет с новыми показателями.
      </div>}
      {notice && <div className={`notice${notice.error ? ' error-notice' : ' success-notice'}`} role={notice.error ? 'alert' : 'status'}>
        <Icon name={notice.error ? 'alert' : 'check'} size={17} /><span>{notice.text}</span>
        <button className="icon-button notice-close" type="button" title="Закрыть уведомление" aria-label="Закрыть уведомление" onClick={() => setNotice(undefined)}><Icon name="close" size={15} /></button>
      </div>}

      <div className="workspace">
        <CardList cards={cards} catalog={catalog} selected={active?.id} onSelect={setSelectedId}
          onAdd={() => setPicker({ mode: 'add' })} onReorder={reorderCard} />
        <section className="preview" aria-label="Предпросмотр">
          <div className="preview-toolbar">
            <span className="section-title"><Icon name="monitor" size={17} />Предпросмотр</span>
            <div className="orientation-controls" aria-label="Ориентация экрана">
              <button type="button" title="Вертикальный экран" aria-label="Вертикальный экран" aria-pressed={view === 'portrait'} onClick={() => setView('portrait')}><Icon name="phone" size={17} /></button>
              <button type="button" title="Горизонтальный экран" aria-label="Горизонтальный экран" aria-pressed={view === 'landscape'} onClick={() => setView('landscape')}><Icon name="phone" size={17} className="phone-landscape" /></button>
            </div>
          </div>
          <div className={`preview-stage ${view}`}>
            <div className="device-shell"><div className="device-screen">
              {draft ? <Dashboard cards={cards} catalog={catalog} published={draft.saved.cards}
                metrics={connected ? agent?.metrics ?? null : null} selected={active?.id} onSelect={setSelectedId} />
                : <span className="preview-empty">{connection === 'loading' ? 'Загрузка макета…' : 'Макет недоступен'}</span>}
            </div></div>
          </div>
          <div className="preview-footer"><span className={`status-dot${dirty ? ' pending' : draft ? ' online' : ''}`} />
            {dirty ? 'Есть неопубликованные изменения' : draft ? 'Макет опубликован' : 'Ожидание макета'}
          </div>
        </section>
        <Inspector card={active} descriptor={activeDescriptor} processInput={processInput}
          canRemove={cards.length > 1} index={activeIndex} count={cards.length}
          onChooseMetric={cardId => setPicker({ mode: 'change', cardId })} onChange={updateCard} onMove={reorderCard} onRemove={removeCard} />
      </div>
    </main>
    {picker && <MetricPicker catalog={catalog} selected={pickerCard?.metric} add={picker.mode === 'add'}
      onChoose={chooseMetric} onClose={() => setPicker(undefined)} />}
    {showPairing && <PairingDialog agent={connected ? agent : null} pending={pending} paired={!!paired} online={!!phoneOnline}
      onClose={() => setShowPairing(false)} onApprove={client.approve} onRevoke={client.revoke} />}
  </div>;
}

function errorText(error: unknown, fallback: string) {
  return error instanceof AgentError && error.message ? error.message : fallback;
}

function CardList({ cards, catalog, selected, onSelect, onAdd, onReorder }: {
  cards: Card[]; catalog: MetricDescriptor[]; selected?: string; onSelect: (id: string) => void;
  onAdd: () => void; onReorder: (id: string, index: number) => void;
}) {
  const [dragId, setDragId] = useState<string>();
  const [dragTarget, setDragTarget] = useState<string>();
  const closeDrag = () => { setDragId(undefined); setDragTarget(undefined); };

  return <section className="workspace-side cards-panel" aria-labelledby="cards-title">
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
    <button type="button" className="button add-button" disabled={!cards.length || cards.length >= cardLimit}
      aria-haspopup="dialog" onClick={onAdd}><Icon name="plus" size={17} />Добавить карточку</button>
  </section>;
}

function Inspector({ card, descriptor, processInput, canRemove, index, count, onChooseMetric, onChange, onMove, onRemove }: {
  card?: Card; descriptor?: MetricDescriptor; processInput: Ref<HTMLInputElement>;
  canRemove: boolean; index: number; count: number; onChooseMetric: (id: string) => void;
  onChange: (id: string, update: Partial<Omit<Card, 'id'>>) => void;
  onMove: (id: string, index: number) => void; onRemove: (id: string) => void;
}) {
  const name = card?.process ?? '';
  const invalidName = !isProcessName(name);
  return <section className="workspace-side inspector" aria-labelledby="inspector-title">
    <div className="side-heading"><h2 className="section-title" id="inspector-title"><Icon name="tune" size={17} />Настройки</h2></div>
    {!card ? <p className="inspector-empty">Выберите карточку</p> : <>
      <label className="field">Название
        <input type="text" value={card.label} maxLength={32} onChange={event => onChange(card.id, { label: event.target.value })}
          placeholder={descriptor?.label ?? card.metric} aria-invalid={!card.label.trim()}
          aria-describedby={card.label.trim() ? undefined : 'label-error'} />
        {!card.label.trim() && <span id="label-error" className="field-error">Введите название карточки.</span>}
      </label>
      <div className="field"><span id="metric-field-label">Показатель</span>
        <button className="source-button" type="button" aria-haspopup="dialog" aria-labelledby="metric-field-label metric-field-value"
          onClick={() => onChooseMetric(card.id)}>
          <Icon name={metricIcon(card.metric, descriptor?.group)} size={17} style={{ color: descriptor?.color ?? card.color }} />
          <span id="metric-field-value">{descriptor?.label ?? card.metric}</span>
          <Icon name="down" size={14} />
        </button>
      </div>
      {card.metric === watchedProcessMetric && <label className="field">Имя процесса
        <input type="text" ref={processInput} value={name} placeholder="chrome.exe" autoComplete="off" spellCheck={false}
          aria-invalid={invalidName} aria-describedby="process-hint" onChange={event => onChange(card.id, { process: event.target.value })} />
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
              onChange={event => onChange(card.id, { color: event.target.value })} />
          </label>
        </div>
      </fieldset>
      {descriptor?.bar && <label className="toggle-row">Шкала показателя<input type="checkbox" checked={card.bar}
        onChange={event => onChange(card.id, { bar: event.target.checked })} /><span className="toggle" aria-hidden="true" /></label>}
      <div className="reorder-row"><span>Порядок</span><div>
        <button type="button" className="icon-button" title="Переместить выше" aria-label="Переместить выше" disabled={index <= 0}
          onClick={() => onMove(card.id, index - 1)}><Icon name="arrowUp" size={16} /></button>
        <button type="button" className="icon-button" title="Переместить ниже" aria-label="Переместить ниже" disabled={index >= count - 1}
          onClick={() => onMove(card.id, index + 1)}><Icon name="arrowDown" size={16} /></button>
      </div></div>
      <button type="button" className="button delete-button" disabled={!canRemove}
        onClick={() => onRemove(card.id)}><Icon name="trash" size={17} />Удалить карточку</button>
    </>}
  </section>;
}

const groupLabels: Record<string, string> = {
  CPU: 'Процессор', GPU: 'Видеокарта', RAM: 'Оперативная память',
  Storage: 'Накопители', Network: 'Сеть', Processes: 'Процессы',
};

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
    const group = Object.hasOwn(groupLabels, option.group) ? groupLabels[option.group] : option.group;
    const haystack = `${option.label} ${option.id} ${option.group} ${group}`.toLocaleLowerCase('ru-RU');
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

function PairingDialog({ agent, pending, paired, online, onClose, onApprove, onRevoke }: {
  agent: AgentState | null; pending: AgentState['pending']; paired: boolean; online: boolean;
  onClose: () => void; onApprove: (code: string) => Promise<unknown>; onRevoke: () => Promise<unknown>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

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
    {pending ? <>
      <p>Сверьте этот код с кодом в приложении Phone Box на телефоне и подтвердите, если они совпадают.</p>
      <div className="pair-code" aria-label={`Код ${pending.code}`}>{pending.code}</div>
      {pending.name && <p className="phone-name">{pending.name}</p>}
      <button type="button" className="button primary-button dialog-action" disabled={busy}
        onClick={() => void perform(() => onApprove(pending.code), 'Телефон подтверждён.')}><Icon name="check" />Коды совпадают</button>
    </> : paired ? <>
      <p>{online ? 'Телефон подключён. Опубликованный макет отображается в приложении.' : 'Телефон привязан. Подключите его по USB и откройте приложение Phone Box.'}</p>
      <button type="button" className="button dialog-action revoke-button" disabled={busy}
        onClick={() => void perform(onRevoke, 'Привязка удалена.')}>Отвязать телефон</button>
    </> : <p>{agent ? 'Подключите телефон к ПК по USB и откройте на нём приложение Phone Box. Когда телефон запросит подключение, здесь появится код.' : 'Подключение станет доступно, когда агент будет на связи.'}</p>}
    {agent?.adb && <div className="adb-status"><Icon name="plug" size={16} /><span>ADB</span><span>{agent.adb}</span></div>}
    {message && <p className="dialog-message" role="status">{message}</p>}
  </dialog>;
}

createRoot(document.getElementById('root')!).render(<Editor />);
