import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AgentError, type agentClient } from './agent';
import { discordVoiceActions, voiceControl, type DiscordState, type DiscordVoiceAction } from './discord';
import { Icon } from './icons';
import './discord-dialog.css';

const statuses = {
  disabled: ['Не настроено', 'Создайте приложение в Discord и введите его данные.'],
  waiting: ['Ожидание Discord', 'Откройте настольный Discord на этом компьютере.'],
  authorizing: ['Авторизация', 'Подтвердите запрос на доступ в настольном Discord.'],
  connected: ['Подключено', ''],
  denied: ['Доступ отклонён', 'Проверьте данные приложения и доступ в App Testers.'],
  unavailable: ['Временно недоступно', 'Проверьте, что настольный Discord запущен и на связи.'],
  error: ['Ошибка подключения', 'Проверьте настройки приложения и повторите авторизацию.'],
} satisfies Record<DiscordState['status'], [string, string]>;

type Action = 'connect' | 'reauthorize' | 'disconnect' | DiscordVoiceAction;

export function DiscordDialog({ client, onClose }: { client: ReturnType<typeof agentClient>; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const secretInput = useRef<HTMLInputElement>(null);
  const lifetime = useRef<AbortController | null>(null);
  const requestVersion = useRef(0);
  const [snapshot, setSnapshot] = useState<DiscordState>();
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState<{ action: Action; text: string }>();
  const [busy, setBusy] = useState<Action>();
  const [clientId, setClientId] = useState<string>();

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (!element.open) element.showModal();
    const controller = new AbortController();
    lifetime.current = controller;
    let timer: number;

    async function poll() {
      if (!element?.open || controller.signal.aborted) return;
      // Discard a read that overlapped the start or end of a change.
      const current = requestVersion.current;
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]);
      try {
        const next = await client.discord(signal);
        if (!controller.signal.aborted && current === requestVersion.current) {
          setSnapshot(next);
          setLoadError('');
        }
      } catch (error) {
        if (!controller.signal.aborted && current === requestVersion.current) {
          setLoadError(requestError(error, 'Не удалось получить состояние Discord от агента.'));
        }
      }
      if (!controller.signal.aborted) timer = window.setTimeout(() => void poll(), 2000);
    }

    void poll();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [client]);

  async function perform(action: Action, request: (signal: AbortSignal) => Promise<DiscordState>) {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || busy) return;
    requestVersion.current++;
    setBusy(action);
    setActionError(undefined);
    try {
      const next = await request(signal);
      if (signal.aborted) return;
      setSnapshot(next);
      setLoadError('');
      if (action === 'connect' || action === 'disconnect') setClientId(undefined);
    } catch (error) {
      if (signal.aborted) return;
      const voice = action === 'mute' || action === 'deaf';
      const fallback = voice ? 'Не удалось изменить голосовые настройки Discord.'
        : action === 'disconnect' ? 'Не удалось удалить подключение.' : 'Не удалось начать авторизацию.';
      const text = voice && error instanceof AgentError && error.status === 409
        ? 'Состояние Discord изменилось. Проверьте текущее состояние и повторите действие.'
        : requestError(error, fallback);
      setActionError({ action, text });
      try {
        const next = await client.discord(AbortSignal.any([signal, AbortSignal.timeout(5000)]));
        if (signal.aborted) return;
        setSnapshot(next);
        setLoadError('');
      } catch (refreshError) {
        if (!signal.aborted) setLoadError(requestError(refreshError, 'Не удалось получить состояние Discord от агента.'));
      }
    } finally {
      requestVersion.current++;
      if (!signal.aborted) setBusy(undefined);
    }
  }

  function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const field = secretInput.current;
    const id = (clientId ?? snapshot?.clientId ?? '').trim();
    if (!field || !id || !field.value || !canConnect) return;
    const credentials = { clientId: id, clientSecret: field.value };
    field.value = '';
    void perform('connect', signal => client.connectDiscord(credentials, signal));
  }

  const status = loadError ? 'error' : snapshot?.status;
  const [label, hint] = loadError ? ['Состояние недоступно', loadError]
    : status ? statuses[status] : ['Проверяем подключение…', ''];
  const canChange = !!snapshot && !loadError && !busy;
  const canConnect = canChange && status !== 'authorizing';

  return <dialog className="discord-dialog" ref={dialog} onClose={onClose} aria-labelledby="discord-title">
    <header className="discord-header">
      <span className="dialog-icon"><Icon name="headphones" size={23} /></span>
      <div>
        <h2 id="discord-title">Discord</h2>
        <p>Подключение к настольному Discord</p>
      </div>
      <button type="button" className="icon-button" aria-label="Закрыть" onClick={() => dialog.current?.close()}>
        <Icon name="close" />
      </button>
    </header>

    <div className="discord-content">
      <section className="discord-connection" aria-label="Состояние подключения">
        <div className="discord-status" role="status" data-status={status}>
          <strong><span className="status-dot" />{label}</strong>
          {hint && <p>{hint}</p>}
        </div>
        {status === 'connected' && snapshot && <>
          <dl className="discord-voice">
            <div className="discord-channel"><dt>Голосовой канал</dt><dd>{snapshot.channel || 'Вы не в канале'}</dd></div>
            {discordVoiceActions.map(control => {
              const { action } = control;
              const { label, statusText, buttonText, command } = voiceControl(snapshot, control);
              return <div key={action}>
                <dt>{label}</dt>
                <dd>
                  <span>{statusText}</span>
                  <button type="button" className="button" disabled={!canChange || !command}
                    onClick={() => command && void perform(action, signal => client.discordVoice(command, signal))}>
                    {buttonText}
                  </button>
                </dd>
              </div>;
            })}
          </dl>
          <p className="field-hint discord-voice-hint">Кнопки меняют настройки в Discord. При выходе из агента Discord может восстановить прежние настройки голоса.</p>
        </>}
        {snapshot?.clientId && <div className="discord-actions">
          <button type="button" className="button" disabled={!canConnect}
            onClick={() => void perform('reauthorize', signal => client.connectDiscord(undefined, signal))}>
            {busy === 'reauthorize' ? 'Авторизация…' : 'Повторить авторизацию'}
          </button>
          <button type="button" className="button revoke-button" disabled={!canChange} onClick={() => {
            if (secretInput.current) secretInput.current.value = '';
            void perform('disconnect', client.disconnectDiscord);
          }}>
            {busy === 'disconnect' ? 'Удаление…' : 'Удалить подключение'}
          </button>
        </div>}
        {actionError && actionError.action !== 'connect' && <p className="field-error discord-action-error" role="alert">{actionError.text}</p>}
      </section>

      <details className="discord-guide" open={!snapshot?.clientId}>
        <summary>Как создать приложение в Discord</summary>
        <ol>
          <li>Откройте <a href="https://discord.com/developers/applications" target="_blank" rel="noopener noreferrer">
            Discord Developer Portal</a> и нажмите <b>New Application</b>.</li>
          <li>В <b>OAuth2 → Redirects</b> добавьте <code>http://127.0.0.1</code> первым в списке и сохраните изменения.</li>
          <li>Если в настольном Discord используется другой аккаунт, пригласите его в <b>App Testers</b> и примите приглашение.</li>
          <li>Скопируйте <b>Client ID</b> и <b>Client Secret</b> из раздела <b>OAuth2</b>.</li>
        </ol>
      </details>

      <form className="discord-form" autoComplete="off" onSubmit={connect}>
        <div className="discord-fields">
          <label className="field">Client ID
            <input type="text" inputMode="numeric" pattern="[1-9][0-9]{14,19}" title="Числовой ID приложения от 15 до 20 цифр" required
              value={clientId ?? snapshot?.clientId ?? ''} disabled={!!busy}
              onChange={event => setClientId(event.currentTarget.value)} />
          </label>
          <label className="field">Client Secret
            <input type="password" autoComplete="new-password" spellCheck={false} ref={secretInput} required disabled={!!busy} />
          </label>
        </div>
        <div className="discord-submit">
          {actionError?.action === 'connect' && <p className="field-error" role="alert">{actionError.text}</p>}
          <button type="submit" className="button primary-button" disabled={!canConnect}>
            <Icon name="link" size={16} />{busy === 'connect' ? 'Подключение…' : 'Подключить приложение'}
          </button>
        </div>
      </form>
    </div>
  </dialog>;
}

function requestError(error: unknown, fallback: string): string {
  if (error instanceof AgentError) {
    if (error.status === 401 || error.status === 403) {
      return 'Откройте редактор через значок Phone Board в области уведомлений Windows.';
    }
    if (error.status === 404) return 'Эта версия агента не поддерживает подключение Discord.';
    if (error.status === 502) return 'Discord отклонил команду. Проверьте, не управляет ли голосом другое приложение.';
    if (error.status === 400 || error.status === 422) return 'Проверьте Client ID и Client Secret приложения.';
  }
  return fallback;
}
