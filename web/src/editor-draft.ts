import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Draft, Layout, ViewOrientation } from './model';
import type { Widget } from './widgets';

export type PageSelection = Partial<Record<ViewOrientation, string>>;
export type WidgetDraft = { initial: Widget; current: Widget };
export type Workspace = { layout: Layout; view: ViewOrientation; pages: PageSelection; widget?: WidgetDraft };
type Snapshot = { draft: Workspace; savedAt: number };
export type PreviewRequest = { session: number; run?: number; layout?: Layout; page?: string; selection?: number };
type Reply = { type: 'open'; published: Layout; saved: Snapshot | null; generation: number | null; transfer: number | null; error: string | null }
  | { type: 'request'; transfer: number | null }
  | { type: 'preview'; error?: string; run?: number; session?: number }
  | { type: 'busy' }
  | { type: 'saved'; savedAt: number | null };

export function useEditorDraft(token: string, draft: Draft | null, view: ViewOrientation, pages: PageSelection,
  widget: WidgetDraft | undefined, restore: (published: Layout, data?: Workspace) => void,
  setGeneration: (value?: number) => void, busy: boolean) {
  const [savedAt, setSavedAt] = useState<number>();
  const [error, setError] = useState('');
  const [previewError, setPreviewError] = useState<Extract<Reply,{type:'preview'}>>();
  const [owner, setOwner] = useState(false);
  const [disconnected, setDisconnected] = useState(false);
  const [transfer, setTransfer] = useState<number | null>(null);
  const channel = useRef<{ preview(request: PreviewRequest): void; update(data: Workspace): void; take(): void; flush(id?: number): void }>(undefined);
  useEffect(() => {
    if (!token) return;
    const socket = new WebSocket('/api/draft');
    let generation: number | null = null;
    let current: Workspace | undefined;
    let pending = false;
    let idle: number | undefined;
    let deadline: number | undefined;
    function flush(release?: number) {
      if (!current || !generation || (!pending && !release) || socket.readyState !== WebSocket.OPEN) return;
      window.clearTimeout(idle);
      window.clearTimeout(deadline);
      deadline = undefined;
      socket.send(JSON.stringify({type:'save', generation, draft:current, transfer:release}));
      pending = false;
    }
    channel.current = {
      preview(request) {
        if (generation && socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({type:'preview',generation,...request}));
        }
      },
      update(data) {
        if (!generation) return;
        pending = !!current;
        current = data;
        if (!pending) return;
        window.clearTimeout(idle);
        idle = window.setTimeout(() => flush(), 500);
        deadline ??= window.setTimeout(() => flush(), 5000);
      },
      take() { socket.send(JSON.stringify({type:'take'})); },
      flush,
    };
    socket.onopen = () => socket.send(token);
    socket.onmessage = event => {
      const reply: Reply = JSON.parse(event.data);
      if (reply.type === 'preview') {
        setPreviewError(reply.error ? reply : undefined);
      } else if (reply.type === 'open') {
        setPreviewError(undefined);
        generation = reply.generation;
        setGeneration(generation ?? undefined);
        setOwner(!!generation);
        setTransfer(reply.transfer);
        setError(reply.error ?? '');
        setSavedAt(reply.saved?.savedAt);
        current = undefined;
        restore(reply.published, reply.saved && !generation ? { ...reply.saved.draft, widget:undefined } : reply.saved?.draft);
      } else if (reply.type === 'request') {
        setTransfer(reply.transfer);
      } else if (reply.type === 'busy') {
        setError('Идёт передача редактирования');
      } else if (reply.savedAt) {
        setSavedAt(reply.savedAt);
        setError('');
      } else {
        pending = true;
        setError('Не удалось сохранить черновик');
      }
    };
    socket.onclose = () => {
      channel.current = undefined;
      generation = null;
      setGeneration();
      setOwner(false);
      setDisconnected(true);
      setTransfer(null);
      setError('Нет связи с хранилищем черновика. Откройте редактор заново.');
    };
    function close() {
      flush();
      socket.close();
    }
    function resume(e: PageTransitionEvent) {
      if (e.persisted) location.reload();
    }
    window.addEventListener('pagehide', close);
    window.addEventListener('pageshow', resume);
    return () => {
      window.removeEventListener('pagehide', close);
      window.removeEventListener('pageshow', resume);
      close();
    };
  }, [token, restore, setGeneration]);
  useLayoutEffect(() => {
    if (!draft) return;
    const { saved, ...layout } = draft;
    channel.current?.update({ layout: { ...layout, version: saved.version }, view, pages, widget });
  }, [draft, view, pages, widget]);
  useLayoutEffect(() => {
    if (owner && transfer && !busy) channel.current?.flush(transfer);
  }, [owner, transfer, busy]);
  const time = savedAt && new Date(savedAt).toLocaleTimeString('ru-RU', {hour:'2-digit',minute:'2-digit'});
  const preview = useCallback((request: PreviewRequest) => channel.current?.preview(request), []);
  return { preview, previewError, status: time ? 'Сохранён в ' + time : '', error, owner, disconnected, transferring: !!transfer,
    take: () => channel.current?.take(),
    // Run after React commits the pointer/drop event and the builder reports its new widget.
    afterDrag: () => queueMicrotask(() => channel.current?.flush()) };
}

export type DraftControls = Pick<ReturnType<typeof useEditorDraft>, 'status' | 'error' | 'transferring' | 'disconnected' | 'afterDrag'>;
