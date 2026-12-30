import type { MediaCommand, PanelRequest } from './model';
import type { DiscordPanelCommand } from './discord';

export type CommandError = 'failed' | 'timeout';

export function mediaCommands(
  post: (message: PanelRequest) => boolean,
  feedback: (cardId: string, error?: CommandError) => void,
  timeoutMs = 4000,
) {
  let sequence = 0;
  const pending = new Map<string, { id: number; timeout: ReturnType<typeof setTimeout> }>();

  function cancel(cardId: string) {
    clearTimeout(pending.get(cardId)?.timeout);
    pending.delete(cardId);
  }

  return {
    send(cardId: string, version: number, command: MediaCommand | DiscordPanelCommand) {
      cancel(cardId);
      const id = ++sequence;
      const timeout = setTimeout(() => feedback(cardId, 'timeout'), 'revision' in command ? 9000 : timeoutMs);
      pending.set(cardId, { id, timeout });
      const posted = 'revision' in command
        ? post({ type: 'discordCommand', id, version, card: cardId, ...command })
        : post({ type: 'command', id, version, card:cardId, ...command });
      if (!posted) {
        cancel(cardId);
        feedback(cardId, 'failed');
      }
    },
    acknowledge(id: number, ok: boolean) {
      for (const [cardId, request] of pending) {
        if (request.id !== id) continue;
        cancel(cardId);
        feedback(cardId, ok ? undefined : 'failed');
        break;
      }
    },
    cancel,
    reset() {
      for (const cardId of pending.keys()) cancel(cardId);
    },
  };
}
