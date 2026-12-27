import assert from 'node:assert/strict';
import test from 'node:test';
import { confirmPublication, editCards, isLayout, layoutForPublication, receiveLayout, recordEdit, travelHistory } from '../src/model.ts';
import { addPage, clonePage, insertPage, movePage, removePage, renamePage } from '../src/page-operations.ts';

const cpu = {
  id: 'cpu', label: 'Процессор', metric: 'cpu', color: '#70e3ba', bar: true, chart: true,
  rect: { x: 45, y: 30, w: 700, h: 300 },
};
const base = {
  version: 1,
  dashboards: {
    portrait: { pages: [
      { id: 'overview', name: 'Обзор', cards: [cpu] },
      { id: 'network', name: 'Сеть', cards: [] },
    ] },
    landscape: { pages: [{ id: 'landscape', name: 'Обзор', cards: [] }] },
  },
};
const initialHistory = () => ({ draft: receiveLayout(null, base), past: [], future: [] });

test('renames and moves a page with independent history and reopens in published order', () => {
  const renamed = recordEdit(initialHistory(), draft => renamePage(draft, 'portrait', 'network', 'Адаптеры'), 'portrait');
  const moved = recordEdit(renamed, draft => movePage(draft, 'portrait', 'network', 0), 'portrait');
  const undone = travelHistory(moved, 'undo');
  assert.deepEqual(undone.draft.dashboards.portrait.pages.map(page => [page.id, page.name]),
    [['overview', 'Обзор'], ['network', 'Адаптеры']]);
  assert.deepEqual(travelHistory(undone, 'undo').draft.dashboards, base.dashboards);
  const redone = travelHistory(undone, 'redo');
  const publication = layoutForPublication(redone.draft);
  assert.ok(isLayout(publication));
  const reopened = receiveLayout(null, confirmPublication(redone.draft, publication).saved);
  assert.deepEqual(reopened.dashboards.portrait.pages.map(page => [page.id, page.name]),
    [['network', 'Адаптеры'], ['overview', 'Обзор']]);
  assert.deepEqual(reopened.dashboards.landscape, base.dashboards.landscape);
  assert.strictEqual(recordEdit(redone, draft => renamePage(draft, 'portrait', 'network', '  ')), redone);
  assert.strictEqual(recordEdit(redone, draft => movePage(draft, 'portrait', 'network', 0)), redone);
});

test('duplicates all settings with separate identities and preserves the copy through undo and redo', () => {
  const source = base.dashboards.portrait.pages[0];
  const copy = clonePage(source, 'overview-copy', card => card.id + '-copy');
  const duplicated = recordEdit(initialHistory(), draft => insertPage(draft, 'portrait', copy, source.id), 'portrait');
  const pages = duplicated.draft.dashboards.portrait.pages;
  assert.deepEqual(pages.map(page => page.id), ['overview', 'overview-copy', 'network']);
  assert.deepEqual(pages[1], {
    id: 'overview-copy', name: 'Обзор',
    cards: [{ ...cpu, id: 'cpu-copy' }],
  });
  assert.notStrictEqual(pages[1].cards[0].rect, source.cards[0].rect);
  const edited = editCards(duplicated.draft, 'portrait', cards =>
    cards.map(card => ({ ...card, rect: { ...card.rect, x: 80 } })), 'overview-copy');
  assert.equal(edited.dashboards.portrait.pages[0].cards[0].rect.x, 45);
  assert.equal(edited.dashboards.portrait.pages[1].cards[0].rect.x, 80);
  assert.deepEqual(duplicated.draft.dashboards.landscape, base.dashboards.landscape);
  const undone = travelHistory(duplicated, 'undo');
  assert.deepEqual(undone.draft.dashboards, base.dashboards);
  const redone = travelHistory(undone, 'redo');
  assert.deepEqual(redone.draft.dashboards.portrait.pages, pages);
  assert.ok(isLayout(layoutForPublication(redone.draft)));
});

test('removes an empty page in one history step and keeps at least one page in each dashboard', () => {
  const added = recordEdit(initialHistory(), draft => addPage(draft, 'landscape', 'details'), 'landscape');
  const removed = recordEdit(added, draft => removePage(draft, 'landscape', 'details'), 'landscape');
  assert.deepEqual(removed.draft.dashboards, base.dashboards);
  assert.strictEqual(recordEdit(removed, draft => removePage(draft, 'landscape', 'landscape')), removed);
  const undone = travelHistory(removed, 'undo');
  const publication = layoutForPublication(undone.draft);
  assert.ok(isLayout(publication));
  assert.deepEqual(receiveLayout(null, publication).dashboards.landscape.pages[1], {
    id: 'details', name: 'Страница 2', cards: [],
  });
  assert.deepEqual(travelHistory(undone, 'redo').draft.dashboards, base.dashboards);
});

test('limits adding and duplicating to 32 pages per dashboard', () => {
  let draft = initialHistory().draft;
  for (let page = 3; page <= 32; page++) draft = addPage(draft, 'portrait', 'page-' + page);
  assert.equal(draft.dashboards.portrait.pages.length, 32);
  assert.strictEqual(addPage(draft, 'portrait', 'over-capacity'), draft);
  const source = draft.dashboards.portrait.pages[0];
  const copy = clonePage(source, 'over-capacity', card => card.id + '-copy');
  assert.strictEqual(insertPage(draft, 'portrait', copy, source.id), draft);
  assert.equal(addPage(draft, 'landscape', 'another-page').dashboards.landscape.pages.length, 2);
});
