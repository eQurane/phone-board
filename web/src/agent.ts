import { discordStatuses, type DiscordCredentials, type DiscordState, type DiscordVoiceCommand } from './discord';
import { isAgentState, type AgentState, type Layout, type UsbDevice, type ViewOrientation } from './model';
import type { Library } from './widgets';
import type { CheckedPackage, PackageImport, PackageSelection } from './packages';

const storageKey = 'phone-board-editor-token';

export function getEditorToken(): string {
  const fragment = location.hash.slice(1);
  if (fragment) history.replaceState(history.state, '', location.pathname + location.search);

  try {
    if (fragment) sessionStorage.setItem(storageKey, fragment);
    return fragment || sessionStorage.getItem(storageKey) || '';
  } catch {
    return fragment;
  }
}

export class AgentError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export function agentClient(token: string) {
  let generation: number | undefined;
  async function fetchResponse(path: string, init: RequestInit = {}) {
    const response = await fetch(`/api/${path}`, {
      ...init,
      cache: 'no-store',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': init.body instanceof Blob ? 'application/octet-stream' : 'application/json',
        ...(init.method === 'POST' && { 'X-Editor-Generation': String(generation) }) },
    });
    if (!response.ok) throw new AgentError(response.status, (await response.text()).trim());
    return response;
  }

  async function request(path: string, init?: RequestInit) {
    return (await fetchResponse(path,init)).json();
  }

  function post(path: string, body: object) {
    return request(path, { method: 'POST', body: JSON.stringify(body) });
  }

  async function discord(path: 'discord' | 'discord/voice', init: RequestInit): Promise<DiscordState> {
    const value = await request(path, init) as Partial<DiscordState> | null;
    if (!value || !value.status || !discordStatuses.includes(value.status)
      || typeof value.revision !== 'number' || !Number.isSafeInteger(value.revision) || value.revision < 0
      || (value.clientId !== null && typeof value.clientId !== 'string')
      || (value.channel !== null && typeof value.channel !== 'string')
      || (value.mute !== null && typeof value.mute !== 'boolean')
      || (value.deaf !== null && typeof value.deaf !== 'boolean')) {
      throw new Error('Агент вернул неожиданный ответ.');
    }
    const { status, revision, clientId, channel, mute, deaf } = value;
    return { status, revision, clientId, channel, mute, deaf };
  }

  return {
    storage: (action?:'open'|'clear'|'reset'|'erase') => action
      ? post('storage',{action,confirmed:action==='erase'}) : request('storage'),
    exportPackage: async (selection: PackageSelection) => (await fetchResponse('packages/export',
      {method:'POST',body:JSON.stringify(selection)})).blob(),
    checkPackage: (body: File):Promise<CheckedPackage> => request('packages/check',{method:'POST',body}),
    importPackage: (change: PackageImport) => post('packages/import',change),
    setGeneration: (value?: number) => { generation = value; },
    async state(signal: AbortSignal, media = false): Promise<AgentState> {
      const value: unknown = await request(media ? 'state?media=1' : 'state', { signal });
      if (!isAgentState(value)) throw new Error('Агент вернул неожиданный ответ.');
      return value;
    },
    approve: (code: string) => post('approve', { code }),
    behavior: (session: number, action: string, enable: boolean, restore = false) =>
      post('behavior', {session,action,enable,restore}),
    editorSettings: (values:NonNullable<AgentState["editorSettings"]>) => post("editor-settings",values),
    panelSettings: (settings: NonNullable<AgentState['panelSettings']>['values']) => post('panel-settings', settings),
    windows: (settings: NonNullable<AgentState['windows']>) => post('windows', settings),
    usbSettings: (settings: NonNullable<AgentState['usbSettings']>) => post('usb/settings', settings),
    prepareUsb: () => post('usb/tools', {}),
    installApk: (device: UsbDevice, file: File) =>
      request('usb/apk?' + new URLSearchParams(device), {method:'POST', body:file}),
    dismissMigration: () => post('dismiss-migration', {}),
    revoke: () => post('revoke', {}),
    retryDelivery: (version: number) => post('retry-delivery', {version}),
    publish: (layout: Layout) => post('publish', layout),
    library: (): Promise<Library> => request('library'),
    resource: async (key: string) => (await fetchResponse('resources/' + key)).blob(),
    upload: (file: File, revision: number): Promise<Library> =>
      request('resources?' + new URLSearchParams({name:file.name,revision:String(revision)}), {method:'POST',body:file}),
    removeResource: (revision: number, id: string, replacement?: string): Promise<Library> =>
      post('resources/remove', { revision, id, replacement }),
    saveLibrary: (value: Library): Promise<Library> => post('library', value),
    history: (): Promise<{ version: number; publishedAt: number | null }[]> => request('history'),
    snapshot: (version: number, signal: AbortSignal): Promise<Layout> => request('history/' + version, { signal }),
    openPage: (version: number, orientation: ViewOrientation, pageId: string, session: number) =>
      post('open-page', { version, orientation, pageId, session }),
    discord: (signal: AbortSignal) => discord('discord', { signal }),
    connectDiscord: (credentials: DiscordCredentials | undefined, signal: AbortSignal) =>
      discord('discord', { method: 'POST', body: JSON.stringify(credentials ?? {}), signal }),
    disconnectDiscord: (signal: AbortSignal) => discord('discord', { method: 'DELETE', signal }),
    discordVoice: (command: DiscordVoiceCommand, signal: AbortSignal) =>
      discord('discord/voice', { method: 'POST', body: JSON.stringify(command), signal }),
  };
}
