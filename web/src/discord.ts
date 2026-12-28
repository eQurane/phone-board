export const discordStatuses = ['disabled', 'waiting', 'authorizing', 'connected', 'denied', 'unavailable', 'error'] as const;

export type DiscordVoiceState = {
  status: typeof discordStatuses[number];
  revision: number;
  channel: string | null;
  mute: boolean | null;
  deaf: boolean | null;
};

export type DiscordState = DiscordVoiceState & { clientId: string | null };
export type DiscordCredentials = { clientId: string; clientSecret: string };

export const discordVoiceActions = [
  { action: 'mute', label: 'Микрофон', enable: 'Включить микрофон', disable: 'Выключить микрофон' },
  { action: 'deaf', label: 'Звук', enable: 'Включить звук', disable: 'Выключить звук' },
] as const;

export type DiscordVoiceAction = typeof discordVoiceActions[number]['action'];
export type DiscordVoiceCommand = { action: DiscordVoiceAction; value: boolean; revision: number };

export function voiceControl(state: DiscordVoiceState, control: typeof discordVoiceActions[number]) {
  const { action, label, enable, disable } = control;
  const off = state.status === 'connected' ? state[action] : null;
  const command: DiscordVoiceCommand | null = off === null
    ? null : { action, value: !off, revision: state.revision };
  return {
    label,
    statusText: off === null ? 'Нет данных' : off ? 'Выключен' : 'Включён',
    buttonText: off === null ? label : off ? enable : disable,
    command,
  };
}

export const partLabels = {
  channel: 'Канал и время', controls: 'Управление звонком', members: 'Участники',
  volume: 'Громкость', connection: 'Пинг', profile: 'Мой профиль',
} as const;
export type DiscordPart = keyof typeof partLabels;
export const defaultDiscordParts: DiscordPart[] = ['channel', 'controls', 'members'];

export function discordParts(card: { metric: string; parts?: DiscordPart[] }): readonly DiscordPart[] {
  if (card.metric === 'discord.voice') return card.parts ?? defaultDiscordParts;
  const name = card.metric.slice('discord.'.length);
  return Object.hasOwn(partLabels, name) ? [name as DiscordPart] : [];
}

export function isDiscordMetric(metric: string): boolean {
  return metric.startsWith('discord.') && (Object.hasOwn(partLabels, metric.slice(8))
    || ['discord.voice', 'discord.mute', 'discord.deaf', 'discord.disconnect'].includes(metric));
}

export function validDiscordParts(parts: unknown): parts is DiscordPart[] {
  return Array.isArray(parts) && parts.length > 0 && parts.length <= Object.keys(partLabels).length
    && new Set(parts).size === parts.length && parts.every(p => typeof p === 'string' && Object.hasOwn(partLabels, p));
}

export type DiscordMember = {
  avatar?: string;
  id: string; name: string; self: boolean; bot: boolean; speaking: boolean;
  mute: boolean; deaf: boolean; localMute: boolean; volume: number;
};
export type DiscordPanelState = DiscordVoiceState & {
  avatar?: string | null;
  username: string | null; guild: string | null; elapsed: number | null;
  memberCount: number; members: DiscordMember[]; volume: number | null;
  ping: number | null; averagePing: number | null; pings: number[];
};
export type DiscordPanelCommand = {
  revision: number; action: DiscordVoiceAction | 'disconnect' | 'volume' | 'memberMute' | 'memberVolume';
  value: number; target: string;
};

function nonNegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}
function isAvatar(value: unknown): boolean {
  return value == null || (typeof value === 'string' && value.length <= 2800 && /^data:image\/webp;base64,[A-Za-z0-9+/]+=*$/.test(value));
}
function isMember(obj: unknown): obj is DiscordMember {
  if (!obj || typeof obj !== 'object') return false;
  const m = obj as Partial<DiscordMember>;
  return typeof m.id === 'string' && /^\d{1,20}$/.test(m.id) && typeof m.name === 'string'
    && [m.self, m.bot, m.speaking, m.mute, m.deaf, m.localMute].every(v => typeof v === 'boolean')
    && isAvatar(m.avatar) && nonNegative(m.volume) && m.volume <= 200;
}

export function isDiscordPanelState(obj: unknown): obj is DiscordPanelState {
  if (!obj || typeof obj !== 'object') return false;
  const s = obj as Partial<DiscordPanelState>;
  return !!s.status && discordStatuses.includes(s.status) && isAvatar(s.avatar)
    && nonNegative(s.revision) && Number.isSafeInteger(s.revision)
    && [s.channel, s.guild, s.username].every(v => v === null || typeof v === 'string')
    && [s.mute, s.deaf].every(v => v === null || typeof v === 'boolean')
    && (s.volume === null || (nonNegative(s.volume) && s.volume <= 200))
    && [s.ping, s.averagePing, s.elapsed].every(v => v === null || nonNegative(v))
    && Array.isArray(s.pings) && s.pings.length <= 20 && s.pings.every(nonNegative)
    && nonNegative(s.memberCount) && Number.isSafeInteger(s.memberCount)
    && Array.isArray(s.members) && s.members.length <= 64 && s.members.every(isMember)
    && new Set(s.members.map(m => m.id)).size === s.members.length;
}
