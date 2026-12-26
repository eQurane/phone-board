import { useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { Dashboard } from './dashboard';
import { parsePanelUpdate, type Layout, type Metrics } from './model';
import './panel.css';

let snapshot: { layout: Layout | null; metrics: Metrics | null } = { layout: null, metrics: null };
const listeners = new Set<() => void>();

window.addEventListener('message', event => {
  const update = parsePanelUpdate(event.data);
  if (!update) return;
  if (update.type === 'layout') snapshot = { ...snapshot, layout: update.layout };
  if (update.type === 'metrics') snapshot = { ...snapshot, metrics: update.metrics };
  if (update.type === 'offline') snapshot = { ...snapshot, metrics: null };
  for (const listener of listeners) listener();
});

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function Panel() {
  const { layout, metrics } = useSyncExternalStore(subscribe, () => snapshot);
  return <main className="panel-screen">
    {layout && <Dashboard cards={layout.cards} metrics={metrics} />}
  </main>;
}

createRoot(document.getElementById('root')!).render(<Panel />);
