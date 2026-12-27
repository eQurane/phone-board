import assert from 'node:assert/strict';
import test from 'node:test';
import { editCards, editPageCanvas, isLayout, layoutForPublication, pageForView, receiveLayout, recordEdit, travelHistory } from '../src/model.ts';
import { clonePage, insertPage, moveResponsiveCard } from '../src/page-operations.ts';
import { cardsInResponsiveOrder, responsiveGrid } from '../src/responsive-layout.ts';
import { defaultPageCanvas } from '../src/page-canvas.ts';

const view = 'portrait';
const pageId = 'overview';

function layoutWithPage(page = {}) {
  return { version: 1, dashboards: {
    portrait: { pages: [
      { id: pageId, name: 'Обзор', cards: [], ...page },
      { id: 'second', name: 'Вторая', cards: [] },
    ] },
    landscape: { pages: [{ id: 'wide', name: 'Горизонтальная', cards: [] }] },
  } };
}

test('publishes Responsive for one page with the original canvas dimensions', () => {
  const canvas = { ...defaultPageCanvas(view), width: 350, height: 825 };
  const layout = layoutWithPage({ canvas });
  const draft = editPageCanvas(receiveLayout(null, layout), view, pageId, { mode: 'responsive' });
  const publication = layoutForPublication(draft);
  assert.equal(isLayout(publication), true);
  assert.deepEqual(publication.dashboards.portrait.pages, [
    { ...layout.dashboards.portrait.pages[0], canvas: { ...canvas, mode: 'responsive' }, responsiveOrder: [] },
    layout.dashboards.portrait.pages[1],
  ]);
  assert.deepEqual(publication.dashboards.landscape, layout.dashboards.landscape);
});

test('lays out twelve cards within the 20∶9 phone and 16∶10 tablet work areas', () => {
  assert.deepEqual(responsiveGrid({ width: 320, height: 740 }, 12), {
    columns: 1, rowHeight: 180, gap: 10, contentHeight: 2270,
  });
  assert.deepEqual(responsiveGrid({ width: 760, height: 1220 }, 12), {
    columns: 4, rowHeight: 400, gap: 10, contentHeight: 1220,
  });
});

const overlappingCards = [
  { id: 'cpu', metric: 'cpu', label: 'CPU', bar: true, color: '#acf5b6', rect: { x: 100, y: 100, w: 500, h: 500 } },
  { id: 'mixer', metric: 'media.mixer', label: 'Микшер', bar: false, color: '#ace1f5', rect: { x: 150, y: 350, w: 500, h: 500 } },
];

test('reopens and reorders an overlapping page in Responsive without editing the Fit and Stretch composition', () => {
  const canvas = { ...defaultPageCanvas(view), mode: 'responsive' };
  const layout = layoutWithPage({ cards: overlappingCards, canvas });
  const initial = { draft: receiveLayout(null, layout), past: [], future: [] };
  const moved = recordEdit(initial, draft => moveResponsiveCard(draft, view, pageId, 'mixer', 0), view);
  const undone = travelHistory(moved, 'undo');
  assert.deepEqual(pageForView(undone.draft, view, pageId), pageForView(initial.draft, view, pageId));
  const redone = travelHistory(undone, 'redo');
  const publication = JSON.parse(JSON.stringify(layoutForPublication(redone.draft)));
  assert.equal(isLayout(publication), true);

  const reopened = receiveLayout(null, publication);
  const responsive = pageForView(reopened, view, pageId);
  assert.deepEqual(cardsInResponsiveOrder(responsive.cards, responsive.responsiveOrder).map(card => card.id), ['mixer', 'cpu']);
  for (const mode of ['fit', 'stretch']) {
    const fixed = pageForView(editPageCanvas(reopened, view, pageId, { mode }), view, pageId);
    assert.deepEqual(fixed.cards, overlappingCards);
    assert.deepEqual(fixed.responsiveOrder, ['mixer', 'cpu']);
  }
});

test('appends new cards and removes deleted cards from the saved Responsive sequence', () => {
  const third = { ...overlappingCards[0], id: 'ram', metric: 'ram' };
  const layout = layoutWithPage({ cards: overlappingCards, responsiveOrder: ['mixer', 'cpu'] });
  const initial = { draft: receiveLayout(null, layout), past: [], future: [] };
  const added = recordEdit(initial, draft => editCards(draft, view, cards => [...cards, third], pageId), view);
  const deleted = recordEdit(added, draft => editCards(draft, view, cards => cards.filter(card => card.id !== 'mixer'), pageId), view);

  assert.deepEqual(pageForView(added.draft, view, pageId).responsiveOrder, ['mixer', 'cpu', 'ram']);
  assert.deepEqual(pageForView(deleted.draft, view, pageId).responsiveOrder, ['cpu', 'ram']);
  assert.equal(isLayout(layoutForPublication(deleted.draft)), true);
  assert.deepEqual(pageForView(travelHistory(deleted, 'undo').draft, view, pageId).responsiveOrder, ['mixer', 'cpu', 'ram']);
});

test('copies Responsive order with the cloned card IDs and changes only the copy', () => {
  const layout = layoutWithPage({
    cards: overlappingCards,
    canvas: { ...defaultPageCanvas(view), mode: 'responsive' },
    responsiveOrder: ['mixer', 'cpu'],
  });
  const initial = receiveLayout(null, layout);
  const source = pageForView(initial, view, pageId);
  const copy = clonePage(source, 'copy', card => card.id + '-copy');
  assert.deepEqual(copy.responsiveOrder, ['mixer-copy', 'cpu-copy']);

  const added = insertPage(initial, view, copy, pageId);
  const moved = moveResponsiveCard(added, view, copy.id, 'cpu-copy', 0);
  assert.deepEqual(pageForView(moved, view, copy.id).responsiveOrder, ['cpu-copy', 'mixer-copy']);
  assert.deepEqual(pageForView(moved, view, pageId), source);
  assert.equal(isLayout(layoutForPublication(moved)), true);
});

test('rejects incomplete, duplicate and foreign card IDs in published Responsive order', () => {
  for (const responsiveOrder of [null, ['cpu'], ['cpu', 'cpu'], ['cpu', 'wide'], Array(2)]) {
    assert.equal(isLayout(layoutWithPage({ cards: overlappingCards, responsiveOrder })), false);
  }
});
