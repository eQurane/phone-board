import assert from 'node:assert/strict';
import test from 'node:test';
import { confirmPublication, editCards, isDirty, isLayout, layoutForPublication, pageForView, receiveLayout, recordEdit, travelHistory } from '../src/model.ts';
import { addPage, clonePage, copyPageToOrientation, insertPage, movePage, removePage, renamePage } from '../src/page-operations.ts';
import { panelPageSelection } from '../src/panel-page-selection.ts';
import { defaultWorkspace } from '../src/page-appearance.ts';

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

test('undoing a rename restores a clean draft regardless of dashboard setting order', () => {
  const layout = structuredClone(base);
  Object.assign(layout.dashboards.portrait, {
    workspace: { ...defaultWorkspace, gap: 15 }, rotation: { enabled: true }, transition: { effect: 'slide', durationMs: 300 },
  });
  const history = { ...initialHistory(), draft: receiveLayout(null, layout) };
  const edited = recordEdit(history, draft => renamePage(draft, 'portrait', 'network', 'Адаптеры'));
  assert.ok(!isDirty(travelHistory(edited, 'undo').draft));
});

test('concurrent page changes retain the local draft and original publication version on conflict', () => {
  const full = structuredClone(base);
  const pages = full.dashboards.portrait.pages;
  while (pages.length < 31) pages.push({ id: 'p' + pages.length, name: 'Экран', cards: [] });
  const initial = receiveLayout(null, full);
  const local = addPage(initial, 'portrait', 'local');
  const remote = layoutForPublication(addPage(initial, 'portrait', 'remote'));
  remote.version++;
  assert.strictEqual(receiveLayout(local, remote), local);
  const renamed = renamePage(initial, 'portrait', 'network', 'Адаптеры');
  const updated = layoutForPublication(editCards(initial, 'portrait', () => [{ ...cpu, id: 'new' }], 'network'));
  updated.version++;
  assert.strictEqual(receiveLayout(renamed, updated), renamed);
});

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

test('adapts a copied free composition to the other orientation as one publishable edit', () => {
  const history = initialHistory();
  const source = history.draft.dashboards.portrait.pages[0];
  const destination = history.draft.dashboards.landscape.pages;
  const copy = copyPageToOrientation(source, 'portrait', 'adapt', destination, 'wide-copy', card => card.id + '-wide');
  const copied = recordEdit(history, draft => insertPage(draft, 'landscape', copy), 'landscape');
  const published = layoutForPublication(copied.draft);
  assert.ok(isLayout(published));
  assert.deepEqual(published.dashboards.portrait, base.dashboards.portrait);
  assert.deepEqual(published.dashboards.landscape.pages.map(page => page.id), ['landscape', 'wide-copy']);
  assert.deepEqual(copy.cards[0].rect, { x: 0, y: 0, w: 1000, h: 1000 });
  assert.equal(copy.cards[0].id, 'cpu-wide');
  assert.deepEqual([copy.canvas.width, copy.canvas.height], [760, 280]);
  const undone = travelHistory(copied, 'undo');
  assert.deepEqual(undone.draft.dashboards, history.draft.dashboards);
  assert.deepEqual(travelHistory(undone, 'redo').draft.dashboards, copied.draft.dashboards);
});

for (const view of ['portrait', 'landscape']) {
  test(`copies a page from ${view} using all three transfer modes and makes the published copy selectable`, () => {
    const target = view === 'portrait' ? 'landscape' : 'portrait';
    const targetSize = view === 'portrait' ? [760, 280] : [320, 720];
    const manual = { x: 45, y: 30, w: 700, h: 300 };
    const source = {
      id: 'source', name: 'Источник',
      canvas: { width: 400, height: 540, mode: 'stretch', alignX: 'start', alignY: 'end', letterboxColor: '#121314' },
      cards: [
        { ...cpu, id: 'first', rect: manual },
        { ...cpu, id: 'second', rect: { x: 50, y: 200, w: 350, h: 350 } },
        { ...cpu, id: 'third', rect: { x: 400, y: 500, w: 350, h: 350 } },
      ],
    };
    const destination = { id: 'destination', name: 'Назначение', cards: [] };
    const draft = receiveLayout(null, { version: 1, dashboards: {
      [view]: { pages: [source] }, [target]: { pages: [destination] },
    } });
    const adaptedRects = view === 'portrait'
      ? [{ x: 0, y: 0, w: 321, h: 1000 }, { x: 333, y: 0, w: 322, h: 1000 }, { x: 667, y: 0, w: 333, h: 1000 }]
      : [{ x: 0, y: 0, w: 488, h: 488 }, { x: 500, y: 0, w: 500, h: 488 }, { x: 0, y: 500, w: 1000, h: 500 }];
    const sourceSnapshot = structuredClone(source);

    for (const mode of ['adapt', 'relative', 'keepCanvas']) {
      const copy = copyPageToOrientation(source, view, mode, [destination], 'copy', card => card.id + '-copy');
      assert.deepEqual(copy.cards.map(card => card.rect), mode === 'adapt' ? adaptedRects : source.cards.map(card => card.rect));
      assert.notStrictEqual(copy.cards[0].rect, manual);
      assert.deepEqual(copy.cards.map(card => card.id), ['first-copy', 'second-copy', 'third-copy']);
      assert.deepEqual(copy.canvas, {
        ...source.canvas,
        width: mode === 'keepCanvas' ? 400 : targetSize[0],
        height: mode === 'keepCanvas' ? 540 : targetSize[1],
        mode: mode === 'keepCanvas' ? 'fit' : 'stretch',
      });
      const edited = insertPage(draft, target, copy);
      const sent = layoutForPublication(edited);
      assert.ok(isLayout(sent));
      assert.deepEqual(sent.dashboards[view].pages, [sourceSnapshot]);
      const published = confirmPublication(edited, sent).saved;
      const choices = panelPageSelection(() => ({ getItem: () => null, setItem: () => {} }));
      choices.reconcile(published);
      choices.remember(target, copy.id);
      assert.deepEqual(pageForView(published, view, choices.pageIds[view]), sourceSnapshot);
      assert.deepEqual(pageForView(published, target, choices.pageIds[target]), copy);
      assert.deepEqual(source, sourceSnapshot);
    }
  });
}

test('keeps the source automatic grid proportions when transferring coordinates or keeping the canvas', () => {
  const { rect, ...automaticCard } = cpu;
  const source = { id: 'auto', name: 'Автосетка', cards: [
    automaticCard, { ...automaticCard, id: 'second' }, { ...automaticCard, id: 'third' },
  ] };
  const [destination] = base.dashboards.landscape.pages;
  const makeCopy = mode => copyPageToOrientation(source, 'portrait', mode, [destination], 'copy', card => card.id + '-copy');
  assert.ok(makeCopy('adapt').cards.every(card => !card.rect));
  for (const mode of ['relative', 'keepCanvas']) {
    assert.deepEqual(makeCopy(mode).cards.map(card => card.rect), [
      { x: 0, y: 0, w: 490, h: 496 },
      { x: 510, y: 0, w: 490, h: 496 },
      { x: 0, y: 504, w: 490, h: 496 },
    ]);
  }
});

test('a dense grid keeps a 64 px gutter and sub-15% tracks on a 320 × 720 canvas', () => {
  const { rect, ...automatic } = cpu;
  const source = { id: 'grid', name: 'Сетка', cards: Array.from({ length: 12 }, (_, i) => ({ ...automatic, id: 'c' + i })) };
  for (const mode of ['relative', 'keepCanvas']) {
    const copy = copyPageToOrientation(source, 'portrait', mode, [], 'copy', card => card.id + '-copy', 64);
    assert.deepEqual(copy.cards[0].rect, { x: 0, y: 0, w: 400, h: 93 });
    assert.deepEqual(copy.cards[11].rect, { x: 600, y: 907, w: 400, h: 93 });
    const draft = insertPage(initialHistory().draft, 'landscape', copy);
    assert.ok(isLayout(layoutForPublication(draft)));
    copy.cards[0].rect.h = 0;
    assert.ok(!isLayout(layoutForPublication(draft)));
  }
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
  const crossOrientation = copyPageToOrientation(
    draft.dashboards.landscape.pages[0], 'landscape', 'adapt', draft.dashboards.portrait.pages,
    'over-capacity', card => card.id + '-copy',
  );
  assert.strictEqual(insertPage(draft, 'portrait', crossOrientation), draft);
  assert.equal(addPage(draft, 'landscape', 'another-page').dashboards.landscape.pages.length, 2);
});
