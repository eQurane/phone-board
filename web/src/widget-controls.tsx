import { createContext, useContext, useEffect, useState } from 'react';
import type { MediaCommand, MediaState } from './model';
import type { DiscordPanelCommand, DiscordVoiceState } from './discord';
import type { NavigationButton } from './navigation-cards';
import { actions, audioLayer, type Layer } from './widgets';
import { widgetTextWidth } from './widget-layout';
import { useCommandClick } from './command-click';

export type WidgetData = { media?: MediaState | null; discord?: DiscordVoiceState | null };
export type WidgetControls = WidgetData & {
  pinned?: boolean;
  navigate?: (button: NavigationButton) => void;
  send?: (command: MediaCommand) => void;
  voice?: (command: DiscordPanelCommand) => void;
};

export const WidgetContext = createContext<WidgetControls>({});

function channel({ mixer }: MediaState, app?: string) {
  if (!app) return mixer?.master;
  const matches = mixer?.apps.filter(ch => ch.label.toLowerCase() === app.toLowerCase());
  return matches?.length === 1 && !matches[0].ambiguous ? matches[0] : undefined;
}

function activation<T>(send: (request: T) => void, request: T) {
  return { request, execute: () => send(request) };
}

function command(layer: Layer, controls: WidgetControls) {
  const {action, id:button, targetPageId} = layer;
  const {media,discord,navigate,send,voice} = controls;
  switch (action) {
    case 'lockComputer':
      return send && activation(send, {button,action,target:'windows'});
    case 'page': case 'next': case 'previous': case 'togglePin':
      return navigate && activation(navigate, { action, targetPageId, icon:'none', size:'medium' });
    case 'discordMute': case 'discordDeaf': case 'disconnect': {
      if (!voice || discord?.status !== 'connected') return;
      const op = action === 'discordMute' ? 'mute' : action === 'discordDeaf' ? 'deaf' : 'disconnect';
      if (op === 'disconnect' ? !discord.channel : discord[op] == null) return;
      const value = op === 'disconnect' ? 0 : Number(!discord[op]);
      return activation(voice, {button, action:op, value, revision:discord.revision, target:''});
    }
    case 'volumeUp': case 'volumeDown': case 'mute': case 'unmute': {
      const target = media && channel(media,layer.app);
      if (target && send) return activation(send, {button,action,target:target.id});
      return;
    }
    case 'previousTrack': case 'nextTrack': case 'playPause': case 'play': case 'pause': {
      const player = media?.player;
      if (!send || !player || (action === 'playPause' && player.playbackKnown === false)) return;
      const op = action === 'previousTrack' ? 'previous' : action === 'nextTrack' ? 'next'
        : action === 'playPause' ? player.playing ? 'pause' : 'play' : action;
      if (player.controls.includes(op)) return activation(send, {button,action:op,target:player.id});
    }
  }
}

function label(layer: Layer, {media,pinned}: WidgetControls) {
  const player = media?.player;
  const audio = media && audioLayer(layer) ? channel(media,layer.app) : null;
  const fallback = layer.fallback ?? '—';
  switch (layer.kind) {
    case 'track': return player?.title || fallback;
    case 'artist': return player?.artist || fallback;
    case 'playback': return player && player.playbackKnown !== false ? player.playing ? 'Играет' : 'Пауза' : fallback;
    case 'volume': return audio ? audio.volume + ' %' : fallback;
    case 'sound': return audio ? audio.muted ? 'Звук выключен' : 'Звук включён' : fallback;
    case 'button':
      if (layer.text) return layer.text;
      if (layer.action === 'playPause' && player && player.playbackKnown !== false) return player.playing ? actions.pause : actions.play;
      if (layer.action === 'togglePin' && pinned) return 'Открепить';
      return actions[layer.action!];
  }
}

export function ControlShape({ layer, fontSize }: {layer:Layer; fontSize:number}) {
  const controls = useContext(WidgetContext);
  const [failed, fail] = useState<string>();
  const [confirmation,confirm] = useState<number>();
  const leaving = layer.action === 'disconnect' && confirmation !== undefined && confirmation === controls.discord?.revision;
  const active = layer.kind === 'button' ? command(layer,controls) : undefined;
  const run = active ? () => {
    if (layer.action === 'disconnect' && !leaving) return confirm(controls.discord?.revision);
    confirm(undefined);
    active.execute();
  } : undefined;
  const click = useCommandClick(active && { ...active.request, leaving }, run);
  useEffect(()=>{
    if (confirmation === undefined) return;
    const timer = setTimeout(()=>confirm(undefined),4000);
    return () => clearTimeout(timer);
  },[confirmation]);
  const {w,h,color,kind,action} = layer;
  if (kind === 'cover') {
    const src = controls.media?.player?.cover;
    if (typeof src === 'string' && src !== failed && /^data:image\/(png|jpeg|webp);base64,/.test(src))
      return <image width={w} height={h} href={src} onError={() => fail(src)} preserveAspectRatio="xMidYMid slice" />;
    return <g><rect width={w} height={h} fill={color} opacity=".12" />
      <text x={w/2} y={h/2} dominantBaseline="central" textAnchor="middle" fill={color} fontSize={Math.min(w,h)*.5}>♪</text></g>;
  }
  const text = leaving ? 'Выйти из канала?' : label(layer,controls);
  if (kind !== 'button') return <text y={h/2} dominantBaseline="central" fill={color} fontSize={fontSize}>{text}</text>;
  const fitted = Math.min(fontSize, fontSize * w * .9 / Math.max(1,widgetTextWidth(text ?? '',fontSize)), h * .8);
  const interactive = !!(controls.navigate || controls.send || controls.voice);
  const pressed = action === 'togglePin' ? controls.pinned : action === 'discordMute' ? controls.discord?.mute
    : action === 'discordDeaf' ? controls.discord?.deaf : undefined;
  return <g role={interactive ? 'button' : undefined} aria-label={text} aria-pressed={pressed ?? undefined}
    aria-disabled={!run} tabIndex={run ? 0 : undefined} cursor={run ? 'pointer' : undefined}
    opacity={!run && interactive ? .5 : 1} {...click} onKeyDown={run && (e => {
      if (!e.repeat && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); run(); }
    })}>
    <rect width={w} height={h} rx={layer.radius} fill={color} fillOpacity={pressed ? .4 : layer.background ? 0 : .13} />
    <text x={w/2} y={h/2} textAnchor="middle" dominantBaseline="central" fill={color} fontSize={fitted}
      fontWeight={600}>{text}</text>
  </g>;
}
