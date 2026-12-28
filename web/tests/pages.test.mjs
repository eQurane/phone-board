import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cardsForView, editCards, isLayout, layoutForPublication, panelVisibility, parsePanelUpdate,
  receiveLayout, recordEdit, travelHistory,
} from '../src/model.ts';
import { addPage } from '../src/page-operations.ts';

const cpu = { id: 'cpu', label: 'Процессор', metric: 'cpu', color: '#70e3ba', bar: true };
const base = {
  version: 1,
  dashboards: {
    portrait: { pages: [{ id: 'portrait', name: 'Обзор', cards: [cpu] }] },
    landscape: { pages: [{ id: 'landscape', name: 'Обзор', cards: [] }] },
  },
};

test('creates and undoes an independently editable page without changing the published layout', () => {
  const initial = { draft: receiveLayout(null, base), past: [], future: [] };
  const added = recordEdit(initial, draft => addPage(draft, 'portrait', 'processes'), 'portrait');
  const edited = recordEdit(added, draft => editCards(draft, 'portrait',
    () => [{ ...cpu, id: 'extra-cpu' }], 'processes'), 'portrait');
  const published = layoutForPublication(edited.draft);
  assert.ok(isLayout(published));
  assert.deepEqual(cardsForView(published, 'portrait', 'processes').map(card => card.id), ['extra-cpu']);
  assert.deepEqual(cardsForView(published, 'portrait').map(card => card.id), ['cpu']);
  assert.deepEqual(published.dashboards.landscape, base.dashboards.landscape);
  assert.strictEqual(edited.draft.saved, base);
  const undone = travelHistory(travelHistory(edited, 'undo'), 'undo');
  assert.deepEqual(undone.draft.dashboards, base.dashboards);
});

test('reads both complete dashboards at capacity and rejects invalid pages as a whole', () => {
  const makePages = (view, count, cardCount) => Array.from({ length: count }, (_, page) => ({
    id: view + '-' + page,
    name: 'Страница ' + (page + 1),
    cards: Array.from({ length: cardCount }, (_, card) => ({ ...cpu, id: view + '-' + page + '-' + card })),
  }));
  const portrait = { pages: makePages('p', 32, 12) };
  const landscape = { pages: makePages('l', 32, 12) };
  const maximum = { ...base, dashboards: { portrait, landscape } };
  assert.ok(JSON.stringify(maximum).length > 32_768);
  const message = layout => JSON.stringify({ type: 'layout', layout });
  assert.deepEqual(parsePanelUpdate(message(maximum)), { type: 'layout', layout: maximum });

  for (const pages of [
    [], makePages('p', 33, 12), makePages('p', 1, 13), [portrait.pages[0], portrait.pages[0]],
    [{ ...portrait.pages[0], cards: [landscape.pages[0].cards[0]] }],
  ]) {
    const invalid = { ...base, dashboards: { portrait: { pages }, landscape } };
    assert.equal(parsePanelUpdate(message(invalid)), null);
  }
});

test('visibility switches to the selected page even if stale observations include the previous page', () => {
  const layout = structuredClone(base);
  layout.dashboards.portrait.pages.push({
    id: 'cpu-detail', name: 'Процессор', cards: [{ ...cpu, id: 'detail-cpu' }],
  });
  const candidates = new Set(['detail-cpu', 'cpu']);
  assert.deepEqual(panelVisibility(layout, true, candidates, 'portrait', 'cpu-detail'),
    { type: 'visibility', version: 1, visible: true, cards: ['detail-cpu'] });
  assert.deepEqual(panelVisibility(layout, true, candidates, 'portrait', 'removed'),
    { type: 'visibility', version: 1, visible: true, cards: ['cpu'] });
});

test('reports up to 24 intersecting cards from the two transition pages', () => {
  const layout = structuredClone(base);
  const [source, target, unrelated] = ['source', 'target', 'unrelated'].map(id => ({
    id, name: id, cards: Array.from({ length: 12 }, (_, index) => ({ ...cpu, id: id + '-' + index })),
  }));
  layout.dashboards.portrait.pages = [source, target, unrelated];
  const sourceIds = source.cards.map(card => card.id);
  const targetIds = target.cards.map(card => card.id);
  const intersecting = new Set([...sourceIds, ...targetIds, unrelated.cards[0].id]);
  const report = (current, other) => panelVisibility(layout, true, intersecting, 'portrait', current, other).cards;

  assert.deepEqual(report(source.id, target.id), [...sourceIds, ...targetIds]);
  assert.deepEqual(report(target.id), targetIds);
  assert.deepEqual(report(source.id), sourceIds);
  intersecting.delete(sourceIds[4]);
  intersecting.delete(targetIds[6]);
  assert.equal(report(source.id, target.id).length, 22);
});
