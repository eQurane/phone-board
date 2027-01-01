import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import type { ObserveMetric } from './dashboard';
import { Icon, metricIcon, type IconName } from './icons';
import type { CommandError } from './media-commands';
import { useCommandClick } from './command-click';
import { formatMediaTime, type Card, type MediaCommand, type MediaMetric, type MediaPlayer, type MediaState, type MixerChannel } from './model';
import './media-cards.css';

export type MediaControls = {
  send: (cardId: string, command: MediaCommand) => void;
  errors: ReadonlyMap<string, CommandError>;
};

const previewHint = 'Управление на телефоне';

export function MediaCard({ card, media, controls, selected, onSelect, connected, observeMetric }: {
  observeMetric?: ObserveMetric;
  card: Card & { metric: MediaMetric }; media: MediaState | null; controls?: MediaControls;
  selected: boolean; onSelect?: () => void; connected: boolean;
}) {
  const observe = useCallback((element: HTMLElement | null) => {
    if (observeMetric && element) return observeMetric(element, card.id);
  }, [card.id, observeMetric]);
  const send = controls && media ? (command: MediaCommand) => controls.send(card.id, command) : undefined;
  const error = controls?.errors.get(card.id);
  const player = media?.player;
  const heading = <>
    <span className="metric-icon"><Icon name={metricIcon(card.metric)} size={18} /></span>
    <span className="metric-label">{card.label || card.metric}</span>
  </>;

  return <article className={`metric-card media-card${selected ? ' is-selected' : ''}${onSelect ? ' is-preview' : ''}`}
    ref={observe} style={{ '--accent': card.color } as CSSProperties} aria-label={onSelect ? undefined : card.label}>
    <header className="media-header">
      {onSelect ? <button type="button" className="metric-header media-select" aria-pressed={selected} onClick={onSelect}>{heading}</button>
        : <span className="metric-header">{heading}</span>}
      {card.metric === 'media.player' && player && <span className={`media-play-state${player.playing ? ' is-playing' : ''}`}>
        <span aria-hidden="true" />{player.playing ? 'Играет' : 'Пауза'}
      </span>}
    </header>
    {card.metric === 'media.player' && <Player key={player?.id} player={player} send={send} connected={connected} />}
    {card.metric === 'media.mixer' && (media?.mixer ? <div className="media-mixer">
      <MixerRow key={media.mixer.master.id} channel={media.mixer.master} send={send} master />
      {!!media.mixer.apps.length && <div className="media-apps" role="group" aria-label="Приложения" tabIndex={send ? 0 : undefined}>
        {media.mixer.apps.map(channel => <MixerRow key={channel.id} channel={channel} send={send} />)}
      </div>}
    </div> : <p className="media-empty"><Icon name="volume" size={22} />{connected ? 'Микшер недоступен' : 'Ожидание данных с ПК'}</p>)}
    {onSelect && <span className="media-preview-hint"><Icon name="phone" size={13} />{previewHint}</span>}
    {error && <p className="media-error" role="status"><Icon name="alert" size={16} />
      {error === 'timeout' ? 'ПК не ответил. Попробуйте ещё раз.' : 'Действие не выполнено.'}
    </p>}
  </article>;
}

function Player({ player, send, connected }: {
  player?: MediaPlayer | null; send?: (command: MediaCommand) => void; connected: boolean;
}) {
  const toggle = player?.playing ? 'pause' : 'play';
  const duration = player?.durationMs ?? 0;
  const position = Math.min(player?.positionMs ?? 0, duration);
  const durationSeconds = Math.ceil(duration / 1000);
  const positionSeconds = position === duration ? durationSeconds : Math.floor(position / 1000);

  return <div className="media-player">
    <div className="media-track">
      <div className="media-track-icon"><Icon name="music" size={24} /></div>
      <div className="media-track-text">
        <strong title={player?.title}>{player?.title || (player ? 'Без названия' : connected ? 'Нет активного сеанса' : 'Ожидание данных с ПК')}</strong>
        {player?.artist && <span title={player.artist}>{player.artist}</span>}
      </div>
    </div>
    <div className="media-playback">
      <MediaSlider label="Позиция воспроизведения" value={positionSeconds} max={durationSeconds} duration={duration}
        disabled={!send || !player?.controls.includes('seek') || duration <= 0}
        onCommit={value => player && send?.({ action: 'seek', target: player.id, value: Math.min(value * 1000, duration) })} />
      <div className="media-transport" role="group" aria-label="Воспроизведение">
        <PlaybackButton icon="previous" label="Предыдущий трек" player={player} send={send} />
        <PlaybackButton icon={toggle} label={toggle === 'play' ? 'Воспроизвести' : 'Пауза'} player={player} send={send} primary />
        <PlaybackButton icon="next" label="Следующий трек" player={player} send={send} />
      </div>
    </div>
  </div>;
}

function PlaybackButton({ icon, label, player, send, primary }: {
  icon: Extract<IconName, 'previous' | 'next' | 'play' | 'pause'>; label: string; player?: MediaPlayer | null;
  send?: (command: MediaCommand) => void; primary?: boolean;
}) {
  const request = player?.controls.includes(icon) && send ? { action: icon, target: player.id } : undefined;
  const click = useCommandClick(request, request && (() => send?.(request)));
  return <button type="button" className={`media-button${primary ? ' media-play-button' : ''}`} aria-label={label} title={label}
    disabled={!request} {...click}>
    <Icon name={icon} size={primary ? 23 : 18} />
  </button>;
}

function MixerRow({ channel, send, master }: {
  channel: MixerChannel; send?: (command: MediaCommand) => void; master?: boolean;
}) {
  const label = channel.label || (master ? 'Общая громкость' : 'Приложение');
  const muteLabel = `Звук · ${label}`;
  const request: MediaCommand = { action: 'mute', target: channel.id, value: Number(!channel.muted) };
  const click = useCommandClick(request, send && (() => send(request)));
  return <div className={`media-channel${master ? ' media-master' : ''}${channel.muted ? ' is-muted' : ''}`}>
    <button type="button" className="media-button media-mute" disabled={!send} aria-label={muteLabel} aria-pressed={!channel.muted}
      title={`${channel.muted ? 'Включить' : 'Выключить'} звук · ${label}`}
      {...click}>
      <Icon name={channel.muted ? 'muted' : 'volume'} size={18} />
    </button>
    <div className="media-channel-body">
      <span className="media-channel-label" title={label}>{label}</span>
      <MediaSlider label={`Громкость · ${label}`} value={channel.volume} max={100} disabled={!send}
        onCommit={value => send?.({ action: 'volume', target: channel.id, value })} />
    </div>
  </div>;
}

function MediaSlider({ label, value, max, duration, disabled, onCommit }: {
  label: string; value: number; max: number; duration?: number; disabled: boolean; onCommit: (number: number) => void;
}) {
  const [draft, setDraft] = useState<number>();
  const pointer = useRef<{ value?: number } | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const display = Math.min(draft ?? value, max);
  const position = duration === undefined ? `${display}%` : formatMediaTime(Math.min(display * 1000, duration));

  function commit(next: number) {
    onCommit(next);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => { if (!pointer.current) setDraft(undefined); }, 900);
  }

  useEffect(() => {
    if (disabled) pointer.current = null;
    if (!pointer.current) setDraft(undefined);
  }, [disabled, value]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  return <div className={`media-slider${duration === undefined ? '' : ' media-timeline'}`}>
    <input type="range" min={0} max={max || 1} value={display} disabled={disabled} aria-label={label} aria-valuetext={position}
      style={{ '--fill': `${max ? 100 * display / max : 0}%` } as CSSProperties}
      onPointerDown={event => {
        pointer.current = {};
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerUp={() => {
        const next = pointer.current?.value;
        pointer.current = null;
        if (next !== undefined && !disabled) commit(next);
      }}
      onLostPointerCapture={() => {
        if (!pointer.current) return;
        pointer.current = null;
        setDraft(undefined);
      }}
      onChange={event => {
        const next = event.currentTarget.valueAsNumber;
        setDraft(next);
        if (pointer.current) pointer.current.value = next;
        else commit(next);
      }} />
    {duration === undefined ? <span className="media-slider-value">{position}</span>
      : <div className="media-time"><span>{position}</span><span>{formatMediaTime(duration)}</span></div>}
  </div>;
}
