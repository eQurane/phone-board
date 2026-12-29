import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { discordParts, discordVoiceActions, voiceControl, type DiscordPanelCommand, type DiscordPanelState, type DiscordPart } from './discord';
import { Icon } from './icons';
import type { Card } from './model';
import './discord-widget.css';

type Member = DiscordPanelState['members'][number];
type Send = (action: DiscordPanelCommand['action'], value: number, target?: string) => void;
type ToggleAction = typeof discordVoiceActions[number]['action'];

const glyphs = {
  discord: <><path d="M8 6.5a11 11 0 0 0-3.1 1.2C3.6 9.8 3 12.4 3 15.2A12.6 12.6 0 0 0 7.4 18l1-1.6m7.6-9.9a11 11 0 0 1 3.1 1.2c1.3 2.1 1.9 4.7 1.9 7.5a12.6 12.6 0 0 1-4.4 2.8l-1-1.6M7 15.4c3.1 1.4 6.9 1.4 10 0M8 6.5l.6 1.2a15 15 0 0 1 6.8 0l.6-1.2"/><path d="M9 12.4h.01m5.98 0h.01" strokeWidth="2.9"/></>,
  channel: <><path d="M4 9h4l5-4v14l-5-4H4zM16 9a4 4 0 0 1 0 6m2.5-8a7 7 0 0 1 0 10"/></>,
  mic: <><rect x="9" y="3" width="6" height="12" rx="3"/><path d="M6 11v1a6 6 0 0 0 12 0v-1m-6 7v3m-3 0h6"/></>,
  micOff: <><path d="m4 4 16 16M9 9v3a3 3 0 0 0 5.2 2M9.7 4.1A3 3 0 0 1 15 6v4m-9 1v1a6 6 0 0 0 9.7 4.7M18 11v1a6 6 0 0 1-.2 1.6M12 18v3m-3 0h6"/></>,
  headphonesOff: <><path d="m4 4 16 16M8.9 3.6A8 8 0 0 1 20 11v4.3M5.2 6.8A8 8 0 0 0 4 11v2m4 3.5V17a2 2 0 0 1-4 0v-3a2 2 0 0 1 2-2c.4 0 .7.1 1 .3M16.6 12.6A2 2 0 0 1 20 14v2"/></>,
  leave: <><path d="M3.3 13.2c4.5-4.2 12.9-4.2 17.4 0 .5.5.6 1.2.4 1.8l-.8 2a1.2 1.2 0 0 1-1.5.7l-3.4-1.1a1.2 1.2 0 0 1-.8-1.1v-1.8a10 10 0 0 0-5.2 0v1.8c0 .5-.3 1-.8 1.1l-3.4 1.1a1.2 1.2 0 0 1-1.5-.7l-.8-2c-.2-.6-.1-1.3.4-1.8Z"/></>,
  users: <><circle cx="9" cy="8" r="3"/><path d="M3 19v-1a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v1m2-13.8a3 3 0 0 1 0 5.6m1 3.7a4 4 0 0 1 3 3.5v1"/></>,
  profile: <><circle cx="12" cy="8" r="3.5"/><path d="M5 20v-1a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v1"/></>,
  voice: <path d="M4 10v4m4-7v10m4-13v16m4-13v10m4-7v4"/>,
  time: <><circle cx="12" cy="12" r="8"/><path d="M12 7.5V12l3 2"/></>,
} as const;

type Glyph = keyof typeof glyphs | 'headphones' | 'activity';

function DiscordIcon({ name, size = 18 }: { name: Glyph; size?: number }) {
  if (name === 'headphones' || name === 'activity') return <Icon name={name} size={size} />;
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{glyphs[name]}</svg>;
}

const headings: Record<string, { icon: Glyph; label: string }> = {
  'discord.voice': { icon: 'discord', label: 'Discord' },
  'discord.channel': { icon: 'channel', label: 'Голосовой канал' },
  'discord.controls': { icon: 'headphones', label: 'Управление голосом' },
  'discord.volume': { icon: 'channel', label: 'Громкость Discord' },
  'discord.members': { icon: 'users', label: 'Участники' },
  'discord.connection': { icon: 'activity', label: 'Голосовая связь' },
  'discord.profile': { icon: 'profile', label: 'Профиль Discord' },
  'discord.mute': { icon: 'mic', label: 'Микрофон' },
  'discord.deaf': { icon: 'headphones', label: 'Звук' },
  'discord.disconnect': { icon: 'leave', label: 'Выход из канала' },
};

const sectionHeadings: Record<DiscordPart, string> = {
  channel: 'Голосовой канал', controls: 'Управление', volume: 'Громкость',
  members: 'Участники', connection: 'Голосовая связь', profile: 'Мой профиль',
};

const waitingMessages: Record<DiscordPanelState['status'], string> = {
  disabled: 'Discord не настроен',
  waiting: 'Ожидание настольного Discord',
  authorizing: 'Подтвердите вход в Discord на ПК',
  connected: '',
  denied: 'Discord отклонил доступ',
  unavailable: 'Настольный Discord недоступен',
  error: 'Ошибка подключения к Discord',
};

export function DiscordCard({ card, discord, send, error, selected = false, onSelect, pending = false, observeMetric }: {
  card: Card;
  discord: DiscordPanelState | null;
  send?: (cardId: string, command: DiscordPanelCommand) => void;
  error?: 'failed' | 'timeout';
  selected?: boolean;
  onSelect?: () => void;
  pending?: boolean;
  observeMetric?: (element: HTMLElement, id: string) => () => void;
}) {
  const observe = useCallback((element: HTMLElement | null) => {
    if (observeMetric && element) return observeMetric(element, card.id);
  }, [card.id, observeMetric]);
  const name = headings[card.metric] ?? headings['discord.voice'];
  const label = card.label || name.label;
  const state = discord?.status === 'connected' ? discord : null;
  const execute: Send | undefined = state && send && !pending ? (action, value, target = '') => {
    send(card.id, { action, value, target, revision: state.revision });
  } : undefined;
  const single = card.metric === 'discord.mute' ? 'mute' : card.metric === 'discord.deaf' ? 'deaf'
    : card.metric === 'discord.disconnect' ? 'disconnect' : undefined;
  const combined = card.metric === 'discord.voice';
  const parts = single ? [] : discordParts(card);
  const controlCard = !!single || parts.some(part => part === 'controls' || part === 'volume' || part === 'members');
  const title = <><span className="discord-widget-heading-icon"><DiscordIcon name={name.icon} /></span>
    <span className="discord-widget-title">{label}</span></>;

  return <article className={`metric-card discord-card${combined ? ' discord-card--voice' : ''}${selected ? ' is-selected' : ''}${onSelect ? ' is-preview' : ''}`}
    ref={observe} data-widget={card.metric} style={{ '--accent': card.color } as CSSProperties} aria-label={onSelect ? undefined : label}
    aria-busy={pending || undefined} onClick={onSelect}>
    <header className="discord-widget-header">
      {onSelect ? <button type="button" className="discord-widget-heading discord-widget-select" aria-pressed={selected}
        onClick={event => { event.stopPropagation(); onSelect(); }}>
        {title}
      </button> : <h2 className="discord-widget-heading">{title}</h2>}
      {combined && state?.channel && <span className="discord-widget-live"><span aria-hidden="true"/>В канале</span>}
    </header>
    {!state && <Empty icon="discord">{discord ? waitingMessages[discord.status] : 'Ожидание данных с ПК'}</Empty>}
    {state && single && <Controls key={state.revision} state={state} send={execute} single={single} label={label} />}
    {state && parts.length > 0 && <div className="discord-widget-sections">
    {parts.map(part => <div key={part} data-section={part} className="discord-widget-section">
      {combined && part !== 'channel' && part !== 'controls' && <h3 className="discord-widget-section-title">{sectionHeadings[part]}</h3>}
      {part === 'channel' && <Channel state={state} />}
      {part === 'controls' && <Controls key={state.revision} state={state} send={execute} />}
      {part === 'volume' && <Volume value={state.volume} label="Громкость Discord"
        onCommit={execute && (value => execute('volume', value))} />}
      {part === 'members' && <Members state={state} send={execute} preview={!!onSelect} />}
      {part === 'connection' && <Connection state={state} />}
      {part === 'profile' && <Profile state={state} />}
    </div>)}</div>}
    {onSelect && controlCard && !single && <p className="discord-widget-preview"><Icon name="phone" size={13} />Управление на телефоне</p>}
    {error && <p className="discord-widget-error" role="status"><Icon name="alert" size={16} />
      {error === 'timeout' ? 'ПК не ответил. Попробуйте ещё раз.' : 'Действие не выполнено.'}
    </p>}
  </article>;
}

function Empty({ children, icon }: { children: ReactNode; icon: Glyph }) {
  return <p className="discord-widget-empty"><DiscordIcon name={icon} size={17} />{children}</p>;
}

function Channel({ state }: { state: DiscordPanelState }) {
  if (!state.channel) return <Empty icon="channel">Вы вне голосового канала</Empty>;
  const elapsed = state.elapsed === null ? null : formatElapsed(state.elapsed);
  return <div className="discord-widget-channel">
    <div className="discord-widget-identity">
      <span className="discord-widget-channel-icon"><DiscordIcon name="channel" size={26} /></span>
      <div className="discord-widget-identity-info">
        <strong title={state.channel}>{state.channel}</strong>
        {state.guild && <span title={state.guild}>{state.guild}</span>}
      </div>
    </div>
    <dl className="discord-widget-channel-facts">
      <div><dt><DiscordIcon name="users" size={14} />Участники</dt><dd>{state.memberCount}</dd></div>
      {elapsed && <div><dt><DiscordIcon name="time" size={14} />В канале</dt><dd>{elapsed}</dd></div>}
    </dl>
  </div>;
}

function formatElapsed(elapsed: number) {
  const seconds = Math.floor(elapsed);
  const secondHand = String(seconds % 60).padStart(2, '0');
  const minutes = Math.floor(seconds / 60) % 60;
  const hours = Math.floor(seconds / 3600);
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${secondHand}` : `${minutes}:${secondHand}`;
}

function toggleIcon(action: ToggleAction, off: boolean | null): Glyph {
  if (action === 'mute') return off ? 'micOff' : 'mic';
  return off ? 'headphonesOff' : 'headphones';
}

function Controls({ state, send, single, label }: {
  state: DiscordPanelState | null;
  label?: string;
  send?: Send;
  single?: ToggleAction | 'disconnect';
}) {
  const [confirm, setConfirm] = useState(false);
  const disconnectButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const canDisconnect = !!(state?.channel && send);
  const showConfirm = confirm && canDisconnect;
  useEffect(() => {
    if (showConfirm) cancelButton.current?.focus();
  }, [showConfirm]);

  function dismiss() {
    setConfirm(false);
    disconnectButton.current?.focus();
  }

  const toggles = discordVoiceActions.filter(({ action }) => !single || action === single);
  return <div className="discord-widget-control-group">
    <div className={`discord-widget-controls${single ? ' discord-widget-controls--single' : ''}`}>
      {toggles.map(control => {
        const status = state && voiceControl(state, control);
        const off = state?.[control.action] ?? null;
        const command = status && status.command;
        const statusText = status ? status.statusText : 'Нет данных';
        return <button key={control.action} type="button" className={`discord-widget-action${off ? ' is-off' : ''}`}
          disabled={!send || !command} aria-label={control.label} aria-pressed={off === null ? undefined : !off}
          title={status ? status.buttonText : control.label}
          onClick={() => { if (command) send?.(command.action, Number(command.value)); }}>
          <DiscordIcon name={toggleIcon(control.action, off)} size={21} />
          <span className="discord-widget-action-label"><strong>{label ?? control.label}</strong><small>{statusText}</small></span>
        </button>;
      })}
      {(!single || single === 'disconnect') && <button ref={disconnectButton} type="button" className="discord-widget-action discord-widget-action--leave"
        disabled={!canDisconnect} aria-expanded={showConfirm} aria-label="Выйти из голосового канала" title="Выйти из голосового канала"
        onClick={() => setConfirm(value => !value)}>
        <DiscordIcon name="leave" size={23} />
        <span className="discord-widget-action-label"><strong>{label ?? 'Выйти'}</strong>
          <small>{single ? state?.channel || 'Вне канала' : state?.channel ? 'Из канала' : 'Вне канала'}</small>
        </span>
      </button>}
    </div>
    {showConfirm && <div className="discord-widget-confirm" role="group" aria-label="Подтверждение выхода"
      onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); dismiss(); } }}>
      <span>Выйти из канала?</span>
      <div>
        <button ref={cancelButton} type="button" onClick={dismiss}>Отмена</button>
        <button type="button" onClick={() => { dismiss(); send?.('disconnect', 0); }}>Выйти</button>
      </div>
    </div>}
  </div>;
}

function Volume({ label, value, onCommit }: { label: string; value: number | null; onCommit?: (value: number) => void }) {
  const [draft, setDraft] = useState<number>();
  const pointer = useRef<{ id: number; value?: number } | null>(null);
  const settle = useRef<number | undefined>(undefined);
  const disabled = !onCommit || value === null;
  const current = draft ?? (value === null ? null : Math.round(value));
  const display = current === null ? '—' : `${current}%`;

  useEffect(() => {
    if (!pointer.current) setDraft(undefined);
  }, [value]);
  useEffect(() => {
    if (!disabled) return;
    if (pointer.current) setDraft(undefined);
    pointer.current = null;
  }, [disabled]);
  useEffect(() => () => window.clearTimeout(settle.current), []);

  function commit(next: number) {
    if (disabled) return;
    if (next !== value) onCommit?.(next);
    window.clearTimeout(settle.current);
    settle.current = window.setTimeout(() => { if (!pointer.current) setDraft(undefined); }, 1000);
  }

  function cancel(id: number) {
    if (pointer.current?.id !== id) return;
    pointer.current = null;
    setDraft(undefined);
  }

  return <div className="discord-widget-volume">
    <input type="range" min={0} max={200} value={current ?? 0} disabled={disabled} aria-label={label}
      aria-valuetext={current === null ? 'Нет данных' : display}
      style={{ '--discord-fill': `${(current ?? 0) / 2}%` } as CSSProperties}
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0) return;
        pointer.current = { id: event.pointerId };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerUp={event => {
        if (pointer.current?.id !== event.pointerId) return;
        const next = pointer.current.value;
        pointer.current = null;
        if (next !== undefined) commit(next);
      }}
      onPointerCancel={event => cancel(event.pointerId)}
      onLostPointerCapture={event => cancel(event.pointerId)}
      onChange={event => {
        const next = event.currentTarget.valueAsNumber;
        setDraft(next);
        if (pointer.current) pointer.current.value = next;
        else commit(next);
      }} />
    <span aria-hidden="true">{display}</span>
  </div>;
}

const avatarColors = ['#9ecafa', '#b6a8f3', '#eab5d4', '#a8dac6', '#e9c398'];

function Avatar({ name, id, image, speaking = false }: { name: string; id: string; image?: string | null; speaking?: boolean }) {
  const [failed, setFailed] = useState<string>();
  const initials = name.trim().split(/\s+/).slice(0, 2).map(word => word.match(/[\p{L}\p{N}]/u)?.[0]).join('').toLocaleUpperCase();
  const palette = Array.from(id).reduce((hash, character) => (hash * 31 + character.charCodeAt(0)) >>> 0, 0);
  return <span aria-hidden="true" className={`discord-widget-avatar${speaking ? ' is-speaking' : ''}`}
    style={{ '--avatar-color': avatarColors[palette % avatarColors.length] } as CSSProperties}>
    {image && image !== failed ? <img alt="" src={image} onError={() => setFailed(image)} />
      : initials || <DiscordIcon name="profile" size={17} />}
  </span>;
}

function Members({ state, send, preview }: { state: DiscordPanelState; send?: Send; preview: boolean }) {
  if (!state.channel) return <Empty icon="users">Вы вне голосового канала</Empty>;
  if (!state.members.length) return <Empty icon="users">Список участников пока пуст</Empty>;
  return <ul className="discord-widget-members" aria-label="Участники голосового канала" tabIndex={!preview ? 0 : undefined}>
    {state.members.map(member => <MemberRow member={member} send={send} key={member.id} />)}
  </ul>;
}

function MemberRow({ member, send }: { member: Member; send?: Send }) {
  const { id, name, self, bot, speaking, mute, deaf, localMute, volume } = member;
  const identity = <div className="discord-widget-member-identity">
    <Avatar name={name} id={id} image={member.avatar} speaking={speaking} />
    <div className="discord-widget-member-text">
      <strong title={name}>{name}</strong>
      {self && <span className="discord-widget-member-tag">Вы</span>}
      {bot && <span className="discord-widget-member-tag">Бот</span>}
    </div>
    {(speaking || mute || deaf) && <div className="discord-widget-member-badges">
      {speaking && <span className="discord-widget-speaking" role="img" title="Говорит" aria-label="Говорит"><DiscordIcon name="voice" size={16} /></span>}
      {mute && <span role="img" title="Микрофон выключен" aria-label="Микрофон выключен"><DiscordIcon name="micOff" size={15} /></span>}
      {deaf && <span role="img" title="Звук выключен" aria-label="Звук выключен"><DiscordIcon name="headphonesOff" size={15} /></span>}
    </div>}
  </div>;
  return <li className={`discord-widget-member${self ? ' discord-widget-member--self' : ''}${speaking ? ' is-speaking' : ''}${localMute ? ' is-muted' : ''}`}>
    {identity}
    {!self && <>
      <div className="discord-widget-member-volume"><Volume value={volume} label={`Громкость — ${name}`}
        onCommit={send && (value => send('memberVolume', value, id))} /></div>
      <button type="button" className="discord-widget-member-mute" disabled={!send} aria-pressed={localMute}
        aria-label={`Приглушение — ${name}`} title={localMute ? `Вернуть звук — ${name}` : `Приглушить — ${name}`}
        onClick={() => send?.('memberMute', Number(!localMute), id)}>
        {localMute ? <Icon name="muted" size={17} /> : <DiscordIcon name="channel" size={17} />}
      </button>
    </>}
  </li>;
}

function Connection({ state }: { state: DiscordPanelState }) {
  if (!state.channel) return <Empty icon="activity">Вы вне голосового канала</Empty>;
  if (state.ping === null && state.averagePing === null && !state.pings.length) return <Empty icon="activity">Discord пока не передал данные о задержке</Empty>;
  return <div className="discord-widget-connection">
    <div className="discord-widget-latency">
      <div><span>Задержка</span><strong>{state.ping === null ? '—' : pingFormat.format(state.ping)}{state.ping !== null && <small> мс</small>}</strong></div>
      {state.averagePing !== null && <div><span>Средняя</span><strong>{pingFormat.format(state.averagePing)}<small> мс</small></strong></div>}
    </div>
    {state.pings.length > 1 && <LatencyChart values={state.pings} />}
  </div>;
}

const pingFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });

function LatencyChart({ values }: { values: number[] }) {
  const gradient = useId();
  const low = Math.min(...values);
  const high = Math.max(...values);
  const range = Math.max(12, high - low);
  const middle = (high + low) / 2;
  const points = values.map((value, index) => {
    const x = 2 + 156 * index / (values.length - 1);
    const y = 23 - 36 * (value - middle) / range;
    return `${x.toFixed(2)},${y.toFixed(2)}`;
  }).join(' ');

  return <svg className="discord-widget-latency-chart" viewBox="0 0 160 46" preserveAspectRatio="none" role="img"
    aria-label={`История задержки. Минимум ${pingFormat.format(low)} мс, максимум ${pingFormat.format(high)} мс`}>
    <defs><linearGradient id={gradient} x1="0" x2="0" y1="0" y2="100%">
      <stop offset="0%" stopColor="currentColor" stopOpacity=".3" />
      <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
    </linearGradient></defs>
    <polygon points={`2,46 ${points} 158,46`} fill={`url(#${gradient})`} />
    <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round"
      strokeLinecap="round" vectorEffect="non-scaling-stroke" />
  </svg>;
}

function Profile({ state }: { state: DiscordPanelState }) {
  const self = state.members.find(member => member.self);
  const name = state.username || self?.name;
  if (!name) return <Empty icon="profile">Профиль недоступен</Empty>;
  return <div className="discord-widget-profile">
    <div className="discord-widget-identity">
      <Avatar id={self?.id || name} name={name} image={state.avatar ?? self?.avatar} speaking={self?.speaking} />
      <div className="discord-widget-identity-info"><strong title={name}>{name}</strong>
        <span title={state.channel ?? undefined}>{state.channel || 'Вне голосового канала'}</span>
      </div>
      {self?.speaking && <span className="discord-widget-speaking" role="img" title="Говорит" aria-label="Говорит"><DiscordIcon name="voice" size={18} /></span>}
    </div>
    <div className="discord-widget-profile-states">
      {discordVoiceActions.map(control => {
        const off = state[control.action];
        return <span key={control.action} className={off ? 'is-off' : undefined}>
          <DiscordIcon name={toggleIcon(control.action, off)} size={15} />
          <span>{control.label}<small>{voiceControl(state, control).statusText}</small></span>
        </span>;
      })}
    </div>
  </div>;
}
