import type { Widget } from './widgets.ts';

type Snapshot = { widget: Widget; ids: string[] };
type Session = Snapshot & { past: Snapshot[]; future: Snapshot[]; group?: number };

export function startSession(widget: Widget): Session {
  return { widget, ids: widget.layers.slice(0, 1).map(layer => layer.id), past: [], future: [] };
}

export function editWidget(session: Session, widget: Widget, ids: string[], group?: number): Session {
  if (session.widget === widget || JSON.stringify(session.widget) === JSON.stringify(widget)) return { ...session, ids };
  const before = { widget: session.widget, ids: session.ids };
  const past = group !== undefined && session.group === group ? session.past : [...session.past.slice(-99), before];
  return { widget, ids, past, future: [], group };
}

export function travelWidget(session: Session, direction: 'undo' | 'redo'): Session {
  const { widget, ids, past, future } = session;
  const undo = direction === 'undo';
  const next = (undo ? past : future).at(-1);
  if (!next) return session;
  return { ...next, past: undo ? past.slice(0,-1) : [...past, { widget, ids }],
    future: undo ? [...future, { widget, ids }] : future.slice(0,-1) };
}
