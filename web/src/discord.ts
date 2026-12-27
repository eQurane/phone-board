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

// Both a single custom button and a group of controls use the same binding.
// The agent only accepts explicit target values for the displayed revision.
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
