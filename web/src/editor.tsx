import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createRoot } from 'react-dom/client';
import { AgentError, agentClient, getEditorToken } from './agent';
import { Dashboard } from './dashboard';
import { Icon } from './icons';
import {
  cardLimit, colors, confirmPublication, isDirty, isLayout, metricOptions, moveCard, receiveLayout,
  type AgentState, type Card, type Draft, type Metric,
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
  const active = cards.find(card => card.id === selectedId) ?? cards[0];
  const activeIndex = cards.indexOf(active);
  const connected = connection === 'ready';
  const dirty = !!draft && isDirty(draft);
  const canPublish = !!draft && dirty && connected && !publishing && isLayout({ version: draft.saved.version, cards });

  function changeCards(update: (cards: Card[]) => Card[]) {
    setDraft(current => current && { ...current, cards: update(current.cards) });
    setNotice(undefined);
  }

  function addCard(metric: Metric) {
    const option = metricOptions[metric];
    const card = { id: crypto.randomUUID(), label: option.label, color: option.color, metric, bar: true };
    changeCards(current => current.length < cardLimit ? [...current, card] : current);
    setSelectedId(card.id);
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
  const phoneOnline = connected && agent?.connected;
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
      {notice && <div className={`notice${notice.error ? ' error-notice' : ' success-notice'}`} role={notice.error ? 'alert' : 'status'}>
        <Icon name={notice.error ? 'alert' : 'check'} size={17} /><span>{notice.text}</span>
        <button className="icon-button notice-close" type="button" title="Закрыть уведомление" aria-label="Закрыть уведомление" onClick={() => setNotice(undefined)}><Icon name="close" size={15} /></button>
      </div>}

      <div className="workspace">
        <CardList cards={cards} selected={active?.id} onSelect={setSelectedId} onAdd={addCard} onReorder={reorderCard} />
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
              {draft ? <Dashboard cards={cards} metrics={connected ? agent?.metrics ?? null : null} selected={active?.id} onSelect={setSelectedId} />
                : <span className="preview-empty">{connection === 'loading' ? 'Загрузка макета…' : 'Макет недоступен'}</span>}
            </div></div>
          </div>
          <div className="preview-footer"><span className={`status-dot${dirty ? ' pending' : draft ? ' online' : ''}`} />
            {dirty ? 'Есть неопубликованные изменения' : draft ? 'Макет опубликован' : 'Ожидание макета'}
          </div>
        </section>
        <Inspector card={active} canRemove={cards.length > 1} index={activeIndex} count={cards.length}
          onChange={updateCard} onMove={reorderCard} onRemove={removeCard} />
      </div>
    </main>
    {showPairing && <PairingDialog agent={connected ? agent : null} pending={pending} paired={!!paired} online={!!phoneOnline}
      onClose={() => setShowPairing(false)} onApprove={client.approve} onRevoke={client.revoke} />}
  </div>;
}

function errorText(error: unknown, fallback: string) {
  return error instanceof AgentError && error.message ? error.message : fallback;
}

function CardList({ cards, selected, onSelect, onAdd, onReorder }: {
  cards: Card[]; selected?: string; onSelect: (id: string) => void;
  onAdd: (metric: Metric) => void; onReorder: (id: string, index: number) => void;
}) {
  const [showAdd, setShowAdd] = useState(false);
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
          <Icon name={card.metric} size={17} className="list-metric" style={{ color: card.color }} />
          <span>{card.label || metricOptions[card.metric].label}</span><Icon name="grip" size={15} className="grip" />
        </button>
      </li>)}
    </ul>
    <button type="button" className="button add-button" disabled={!cards.length || cards.length >= cardLimit}
      aria-expanded={showAdd} onClick={() => setShowAdd(current => !current)}><Icon name="plus" size={17} />Добавить карточку</button>
    {showAdd && <div className="add-options">
      {(['cpu', 'ram'] as const).map(metric => <button type="button" key={metric} onClick={() => { onAdd(metric); setShowAdd(false); }}>
        <Icon name={metric} size={17} style={{ color: metricOptions[metric].color }} />{metricOptions[metric].label}
      </button>)}
    </div>}
  </section>;
}

function Inspector({ card, canRemove, index, count, onChange, onMove, onRemove }: {
  card?: Card; canRemove: boolean; index: number; count: number;
  onChange: (id: string, update: Partial<Omit<Card, 'id'>>) => void;
  onMove: (id: string, index: number) => void; onRemove: (id: string) => void;
}) {
  return <section className="workspace-side inspector" aria-labelledby="inspector-title">
    <div className="side-heading"><h2 className="section-title" id="inspector-title"><Icon name="tune" size={17} />Настройки</h2></div>
    {!card ? <p className="inspector-empty">Выберите карточку</p> : <>
      <label className="field">Название
        <input type="text" value={card.label} maxLength={32} onChange={event => onChange(card.id, { label: event.target.value })}
          placeholder={metricOptions[card.metric].label} aria-invalid={!card.label.trim()}
          aria-describedby={card.label.trim() ? undefined : 'label-error'} />
        {!card.label.trim() && <span id="label-error" className="field-error">Введите название карточки.</span>}
      </label>
      <label className="field">Показатель
        <span className="select-wrap">
          <Icon name={card.metric} size={17} />
          <select value={card.metric} onChange={event => onChange(card.id, { metric: event.target.value as Metric })}>
            <option value="cpu">Процессор (CPU)</option><option value="ram">Оперативная память (RAM)</option>
          </select>
          <Icon name="down" size={14} />
        </span>
      </label>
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
      <label className="toggle-row">Шкала загрузки<input type="checkbox" checked={card.bar}
        onChange={event => onChange(card.id, { bar: event.target.checked })} /><span className="toggle" aria-hidden="true" /></label>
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
