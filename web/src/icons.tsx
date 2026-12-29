import type { CSSProperties } from 'react';

const paths = {
  microphone: <><rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11v1a7 7 0 0 0 14 0v-1m-7 8v3"/></>,
  members: <><circle cx="9" cy="8" r="3"/><path d="M3 20v-1a6 6 0 0 1 12 0v1m0-15a3 3 0 0 1 0 6m2 3a6 6 0 0 1 4 6"/></>,
  profile: <><circle cx="12" cy="8" r="4"/><path d="M4 21a8 7 0 0 1 16 0"/></>,
  hangup: <path d="M2 14q10-10 20 0l-2 4-5-2v-3q-3-1-6 0v3l-5 2z"/>,
  logo: <><rect x="3" y="3" width="18" height="18" rx="5"/><path d="M7 13h2l2-4 2 6 2-4h2"/></>,
  cpu: <><rect x="5" y="5" width="14" height="14" rx="3"/><rect x="9" y="9" width="6" height="6" rx="1"/><path d="M9 3v2m6-2v2M9 19v2m6-2v2M3 9h2m-2 6h2m14-6h2m-2 6h2"/></>,
  gpu: <><rect x="3" y="5" width="16" height="13" rx="2"/><circle cx="10" cy="11.5" r="3"/><path d="M19 8h2m-2 7h2M6 18v3m4-3v3"/></>,
  ram: <><rect x="3" y="6" width="18" height="11" rx="2"/><path d="M7 10h2m2 0h2m2 0h2M6 17v3m4-3v3m4-3v3m4-3v3"/></>,
  storage: <><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M3 13h18m-14 3h.01m4 0h.01"/></>,
  network: <><path d="M5 20v-4m5 4v-8m5 8V8m5 12V4"/></>,
  processes: <><rect x="3" y="4" width="18" height="16" rx="3"/><path d="m7 9 3 3-3 3m6 0h4"/></>,
  activity: <path d="M3 12h4l3-6 4 12 3-6h4"/>,
  music: <><path d="M9 18V6l12-3v12M9 10l12-3"/><ellipse cx="6" cy="18" rx="3" ry="2"/><ellipse cx="18" cy="15" rx="3" ry="2"/></>,
  mixer: <><path d="M5 3v5m0 4v9m7-18v10m0 4v4m7-18v3m0 4v11"/><path d="M3 8h4v4H3zm7 5h4v4h-4zm7-7h4v4h-4z"/></>,
  spectrum: <path d="M3 10v4m4-7v10m5-14v18m5-15v12m4-9v6"/>,
  play: <path d="M8 5l11 7-11 7z" fill="currentColor"/>,
  pause: <><rect x="7" y="5" width="3" height="14" rx=".6" fill="currentColor"/><rect x="14" y="5" width="3" height="14" rx=".6" fill="currentColor"/></>,
  previous: <><path d="M7 6v12"/><path d="m18 6-9 6 9 6z" fill="currentColor"/></>,
  next: <><path d="M17 6v12"/><path d="m6 6 9 6-9 6z" fill="currentColor"/></>,
  volume: <><path d="M3 9h4l5-4v14l-5-4H3z"/><path d="M16 9a4 4 0 0 1 0 6m2-9a8 8 0 0 1 0 12"/></>,
  headphones: <><path d="M4 13v-2a8 8 0 0 1 16 0v2"/><rect x="4" y="12" width="4" height="7" rx="2"/><rect x="16" y="12" width="4" height="7" rx="2"/></>,
  muted: <><path d="M3 9h4l5-4v14l-5-4H3zm13 1 4 4m0-4-4 4"/></>,
  search: <><circle cx="10.5" cy="10.5" r="5.5"/><path d="m15 15 4.5 4.5"/></>,
  plus: <path d="M12 5v14M5 12h14"/>,
  close: <path d="m6 6 12 12m0-12L6 18"/>,
  chevron: <path d="m9 18 6-6-6-6"/>,
  ellipsis: <><circle cx="5" cy="12" r=".8"/><circle cx="12" cy="12" r=".8"/><circle cx="19" cy="12" r=".8"/></>,
  down: <path d="m6 9 6 6 6-6"/>,
  arrowRight: <path d="M5 12h14m-6-6 6 6-6 6"/>,
  arrowLeft: <path d="M19 12H5m6 6-6 6 6 6"/>,
  pin: <path d="M9 3h6l-1 6 3 4v2H7v-2l3-4-1-6ZM12 15v6"/>,
  arrowUp: <path d="M12 19V5m-6 6 6-6 6 6"/>,
  arrowDown: <path d="M12 5v14m-6-6 6 6 6-6"/>,
  send: <><path d="M21 3 3 10l7 3 3 8 8-18ZM10 13l5-5"/></>,
  grip: <><circle cx="9" cy="5" r=".7"/><circle cx="15" cy="5" r=".7"/><circle cx="9" cy="12" r=".7"/><circle cx="15" cy="12" r=".7"/><circle cx="9" cy="19" r=".7"/><circle cx="15" cy="19" r=".7"/></>,
  phone: <><rect x="6" y="2.5" width="12" height="19" rx="2.5"/><path d="M11 18h2"/></>,
  monitor: <><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M12 17v4m-4 0h8"/></>,
  grid: <><rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/></>,
  tune: <><path d="M4 7h8m4 0h4M4 17h4m4 0h8"/><circle cx="14" cy="7" r="2"/><circle cx="10" cy="17" r="2"/></>,
  trash: <><path d="M4 7h16m-2 0-1 13H7L6 7m3 0V4h6v3m-5 4v5m4-5v5"/></>,
  check: <path d="m5 12 4 4L19 6"/>,
  plug: <><path d="M9 3v5m6-5v5M7 8h10v4a5 5 0 0 1-10 0V8Zm5 9v4"/></>,
  info: <><circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/></>,
  alert: <><circle cx="12" cy="12" r="9"/><path d="M12 7v5m0 4h.01"/></>,
  link: <><path d="m10 14 4-4m-6 6-1 1a3.5 3.5 0 0 1-5-5l5-5a3.5 3.5 0 0 1 5 0m4 1 1-1a3.5 3.5 0 0 1 5 5l-5 5a3.5 3.5 0 0 1-5 0"/></>,
} as const;

export type IconName = keyof typeof paths;

export function metricIcon(metric: string, group?: string): IconName {
  if (metric === 'navigation.button') return 'arrowRight';
  if (metric === 'discord.mute') return 'microphone';
  if (metric === 'discord.disconnect') return 'hangup';
  if (metric === 'discord.members') return 'members';
  if (metric === 'discord.profile') return 'profile';
  if (metric === 'discord.connection') return 'activity';
  if (metric === 'discord.volume' || metric === 'discord.channel') return 'volume';
  if (metric === 'discord.controls') return 'tune';
  if (metric.startsWith('discord.')) return 'headphones';
  if (metric === 'media.player') return 'music';
  if (metric === 'media.mixer') return 'mixer';
  if (metric === 'media.spectrum') return 'spectrum';
  switch (group?.toLowerCase() ?? metric.split('.')[0]) {
    case 'cpu': return 'cpu';
    case 'gpu': return 'gpu';
    case 'ram': return 'ram';
    case 'disk':
    case 'storage': return 'storage';
    case 'net':
    case 'network': return 'network';
    case 'process':
    case 'processes': return 'processes';
    default: return 'activity';
  }
}

export function Icon({ name, size = 18, className, style }: {
  name: IconName; size?: number; className?: string; style?: CSSProperties;
}) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" className={className} style={style}>
    {paths[name]}
  </svg>;
}
