import { isAgentState, type AgentState, type Layout, type ViewOrientation } from './model';

const storageKey = 'phone-box-editor-token';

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
  async function request(path: string, init: RequestInit = {}) {
    const response = await fetch(`/api/${path}`, {
      ...init,
      cache: 'no-store',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    });
    if (!response.ok) throw new AgentError(response.status, (await response.text()).trim());
    return response.json();
  }

  function post(path: string, body: object) {
    return request(path, { method: 'POST', body: JSON.stringify(body) });
  }

  return {
    async state(signal: AbortSignal): Promise<AgentState> {
      const value: unknown = await request('state', { signal });
      if (!isAgentState(value)) throw new Error('Агент вернул неожиданный ответ.');
      return value;
    },
    approve: (code: string) => post('approve', { code }),
    revoke: () => post('revoke', {}),
    publish: (layout: Layout) => post('publish', layout),
    openPage: (version: number, orientation: ViewOrientation, pageId: string, session: number) =>
      post('open-page', { version, orientation, pageId, session }),
  };
}
