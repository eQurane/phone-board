import assert from 'node:assert/strict';
import test from 'node:test';
import { editPageCanvas, isLayout, layoutForPublication, receiveLayout, recordEdit, travelHistory } from '../src/model.ts';
import { defaultPageCanvas, phoneCanvasSize, placePageCanvas } from '../src/page-canvas.ts';

test('Fit preserves a circle and keeps the entire 20∶9 composition visible on a 16∶10 screen', () => {
  const canvas = { ...defaultPageCanvas('portrait'), width: 360, height: 800 };
  assert.deepEqual(placePageCanvas(canvas, { width: 360, height: 800 }), {
    x: 0, y: 0, scaleX: 1, scaleY: 1,
  });
  assert.deepEqual(placePageCanvas(canvas, { width: 800, height: 1280 }), {
    x: 112, y: 0, scaleX: 1.6, scaleY: 1.6,
  });
  assert.deepEqual(placePageCanvas({ ...canvas, alignX: 'end' }, { width: 800, height: 1280 }), {
    x: 224, y: 0, scaleX: 1.6, scaleY: 1.6,
  });
});

test('Stretch fills a 16∶10 landscape screen independently along both axes', () => {
  const canvas = { ...defaultPageCanvas('landscape'), width: 800, height: 360, mode: 'stretch', alignY: 'end' };
  assert.deepEqual(placePageCanvas(canvas, { width: 1280, height: 800 }), {
    x: 0, y: 0, scaleX: 1.6, scaleY: 800 / 360,
  });
});

test('updates and publishes only the selected page canvas, with independent undo', () => {
  const layout = {
    version: 1,
    dashboards: {
      portrait: { pages: [{ id: 'main', name: 'Обзор', cards: [] }, { id: 'other', name: 'Карточки', cards: [] }] },
      landscape: { pages: [{ id: 'wide', name: 'Обзор', cards: [] }] },
    },
  };
  const history = { draft: receiveLayout(null, layout), past: [], future: [] };
  const edited = recordEdit(history, draft => editPageCanvas(draft, 'portrait', 'other', { height: 640 }), 'portrait');
  const publication = layoutForPublication(edited.draft);
  assert.equal(isLayout(publication), true);
  assert.deepEqual(publication.dashboards.portrait.pages, [
    layout.dashboards.portrait.pages[0],
    { ...layout.dashboards.portrait.pages[1], canvas: { ...defaultPageCanvas('portrait'), height: 640 } },
  ]);
  assert.deepEqual(publication.dashboards.landscape, layout.dashboards.landscape);
  assert.deepEqual(travelHistory(edited, 'undo').draft.dashboards, layout.dashboards);
});

test('rejects malformed canvas settings before receiving a published page', () => {
  const canvas = defaultPageCanvas('portrait');
  const publication = {
    version: 1,
    dashboards: {
      portrait: { pages: [{ id: 'main', name: 'Canvas', cards: [], canvas }] },
      landscape: { pages: [{ id: 'wide', name: 'Overview', cards: [] }] },
    },
  };
  assert.equal(isLayout(publication), true);
  for (const invalid of [null, { width: 0 }, { height: 1.5 }, { height: 16385 }, { mode: 'auto' },
    { alignX: 'middle' }, { letterboxColor: 'red' }, { unknown: true }]) {
    const rejected = structuredClone(publication);
    rejected.dashboards.portrait.pages[0].canvas = invalid && { ...canvas, ...invalid };
    assert.equal(isLayout(rejected), false);
  }
});

test('can copy measured phone work area only for its current orientation', () => {
  const phone = {
    orientation: 'portrait', width: 360, height: 800, density: 3,
    safeInsets: { top: 0, right: 0, bottom: 0, left: 0 },
    workArea: { width: 320, height: 725 },
  };
  assert.deepEqual(phoneCanvasSize(phone, 'portrait'), { width: 320, height: 725 });
  assert.equal(phoneCanvasSize(phone, 'landscape'), undefined);
  assert.equal(phoneCanvasSize({ ...phone, workArea: undefined }, 'portrait'), undefined);
});
