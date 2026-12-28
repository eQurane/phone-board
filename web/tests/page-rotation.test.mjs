import assert from 'node:assert/strict';
import test from 'node:test';
import { createPageRotation } from '../src/page-rotation.ts';
import { panelPageSelection } from '../src/panel-page-selection.ts';

function panelClock({ mock }) {
  mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0;
  const clock = {
    now: () => now,
    schedule(callback, delayMs) {
      const timeout = setTimeout(callback, delayMs);
      return () => clearTimeout(timeout);
    },
  };
  return {
    clock,
    after(ms) {
      now += ms;
      mock.timers.tick(ms);
    },
  };
}

function page(id, included = true, durationSeconds = 15) {
  return { id, name: id, cards: [], rotation: { included, durationSeconds } };
}

test('rotates in dashboard order, skips excluded pages and wraps around', context => {
  const { clock, after } = panelClock(context);
  const dashboard = { rotation: { enabled: true }, pages: [page('a', true, 1), page('b', false), page('c', true, 2)] };
  const visited = [];
  const rotation = createPageRotation(id => {
    visited.push(id);
    rotation.update(dashboard, id, true);
  }, clock);
  rotation.update(dashboard, 'a', true);

  after(999);
  assert.deepEqual(visited, []);
  after(1);
  assert.deepEqual(visited, ['c']);
  after(1999);
  assert.deepEqual(visited, ['c']);
  after(1);
  assert.deepEqual(visited, ['c', 'a']);
});

test('starts a timer only when rotation is enabled and at least two pages are included', context => {
  const { clock, after } = panelClock(context);
  const visited = [];
  const rotation = createPageRotation(id => visited.push(id), clock);
  const pages = [page('a', true, 1), page('b', true, 1)];

  rotation.update({ pages }, 'a', true);
  after(1000);
  rotation.update({ rotation: { enabled: true }, pages: [page('a', false, 1), page('b', false)] }, 'a', true);
  after(1000);
  rotation.update({ rotation: { enabled: true }, pages: [page('a', false, 1), page('b')] }, 'a', true);
  after(1000);
  assert.deepEqual(visited, []);

  rotation.update({ rotation: { enabled: true }, pages }, 'a', true);
  after(1000);
  assert.deepEqual(visited, ['b']);
});

test('a manually selected excluded page uses its duration and advances to the next included page', context => {
  const { clock, after } = panelClock(context);
  const visited = [];
  const rotation = createPageRotation(id => visited.push(id), clock);
  const dashboard = {
    rotation: { enabled: true },
    pages: [page('a'), page('b', false, 3600), page('c')],
  };
  rotation.update(dashboard, 'a', true);
  after(500);
  rotation.update(dashboard, 'b', true);

  after(3_599_999);
  assert.deepEqual(visited, []);
  assert.equal(rotation.remainingMs(), 1);
  after(1);
  assert.deepEqual(visited, ['c']);
});

test('returning after an orientation change or an inactive panel starts a full interval', context => {
  const { clock, after } = panelClock(context);
  const visited = [];
  const rotation = createPageRotation(id => visited.push(id), clock);
  const portrait = {
    rotation: { enabled: true },
    pages: [{ id: 'p1', name: 'p1', cards: [] }, page('p2')],
  };
  const landscape = { rotation: { enabled: true }, pages: [page('l1', true, 1), page('l2')] };
  rotation.update(portrait, 'p1', true);
  after(14_000);
  rotation.update(landscape, 'l1', true);
  after(1000);
  assert.deepEqual(visited, ['l2']);

  rotation.update(portrait, 'p1', true);
  assert.equal(rotation.remainingMs(), 15_000);
  after(14_000);
  rotation.update(portrait, 'p1', false);
  after(120_000);
  assert.equal(rotation.remainingMs(), undefined);
  assert.deepEqual(visited, ['l2']);

  rotation.update(portrait, 'p1', true);
  after(10_000);
  rotation.update(structuredClone(portrait), 'p1', true);
  after(4999);
  assert.deepEqual(visited, ['l2']);
  after(1);
  assert.deepEqual(visited, ['l2', 'p2']);
});

test('resumes the remaining time at zero pause and defaults to 60 seconds from the last release', context => {
  const { clock, after } = panelClock(context);
  const visited = [];
  const rotation = createPageRotation(id => visited.push(id), clock);
  const pages = [page('a'), page('b')];
  rotation.update({ rotation: { enabled: true, interactionPauseSeconds: 0 }, pages }, 'a', true);
  after(12_000);
  rotation.setInteracting(true);
  after(200_000);
  assert.deepEqual(visited, []);
  rotation.setInteracting(false);
  after(2999);
  assert.deepEqual(visited, []);
  after(1);
  assert.deepEqual(visited, ['b']);

  rotation.update({ rotation: { enabled: true }, pages }, 'a', true);
  after(12_000);
  rotation.setInteracting(true);
  after(100_000);
  rotation.setInteracting(false);
  after(59_999);
  rotation.setInteracting(true);
  after(100_000);
  rotation.setInteracting(false);
  after(59_999);
  assert.deepEqual(visited, ['b']);
  after(1);
  assert.deepEqual(visited, ['b', 'b']);
});

test('keeps a selected page pinned across orientation, inactivity and publication until it is removed', context => {
  const { clock, after } = panelClock(context);
  const pages = {
    portrait: { rotation: { enabled: true }, pages: [page('p1'), page('p2')] },
    landscape: { rotation: { enabled: true }, pages: [page('l1'), page('l2')] },
  };
  const persisted = new Map();
  const storage = () => ({ getItem: key => persisted.get(key), setItem: (key, value) => persisted.set(key, value) });
  const panel = panelPageSelection(storage);
  panel.reconcile({ dashboards: pages });
  panel.remember('portrait', 'p2');
  const visited = [];
  const rotation = createPageRotation(id => visited.push(id), clock);
  rotation.update(pages.portrait, panel.pageIds.portrait, true, 'portrait');
  rotation.setPinned(true);
  after(200_000);
  rotation.update(pages.portrait, 'p2', false, 'portrait');
  rotation.update(pages.landscape, 'l1', true, 'landscape');
  assert.equal(rotation.isPinned(), false);
  rotation.setPinned(true);

  const reordered = { ...pages, portrait: { ...pages.portrait, pages: [page('p2'), page('p1')] } };
  rotation.reconcilePinnedPages(reordered);
  rotation.update(reordered.portrait, 'p2', true, 'portrait');
  assert.equal(rotation.isPinned(), true);
  after(200_000);
  assert.deepEqual(visited, []);

  const reopened = panelPageSelection(storage);
  const restarted = createPageRotation(() => {}, clock);
  restarted.update(reordered.portrait, reopened.pageIds.portrait, true, 'portrait');
  assert.equal(reopened.pageIds.portrait, 'p2');
  assert.equal(restarted.isPinned(), false);
  assert.equal(restarted.remainingMs(), 15_000);

  const removed = { ...pages, portrait: { ...pages.portrait, pages: [page('p1'), page('p3')] } };
  rotation.reconcilePinnedPages(removed);
  panel.reconcile({ dashboards: removed });
  rotation.update(removed.portrait, panel.pageIds.portrait, true, 'portrait');
  assert.equal(rotation.isPinned(), false);
  after(15_000);
  assert.deepEqual(visited, ['p3']);
  rotation.update(removed.landscape, 'l1', true, 'landscape');
  assert.equal(rotation.isPinned(), true);
});

test('unpins after explicit unpinning or a manual navigation and waits the configured pause', context => {
  const { clock, after } = panelClock(context);
  const dashboard = {
    rotation: { enabled: true, interactionPauseSeconds: 3600 },
    pages: [page('a'), page('b', false), page('c')],
  };
  const visited = [];
  const rotation = createPageRotation(id => visited.push(id), clock);
  rotation.update(dashboard, 'a', true);
  rotation.setPinned(true);
  rotation.setPinned(false);
  assert.equal(rotation.isPinned(), false);

  rotation.setPinned(true);
  rotation.update(dashboard, 'b', true);
  rotation.manualNavigation();
  assert.equal(rotation.isPinned(), false);
  after(3_599_999);
  assert.deepEqual(visited, []);
  after(1);
  assert.deepEqual(visited, ['c']);

  rotation.update(dashboard, 'b', true);
  rotation.setPinned(true);
  rotation.manualNavigation();
  assert.equal(rotation.isPinned(), false);
  assert.equal(rotation.remainingMs(), 3_600_000);
});

test('a manual transition consumes the pause measured from release without overlapping transitions', context => {
  const { clock, after } = panelClock(context);
  const dashboard = { rotation: { enabled: true, interactionPauseSeconds: 3 }, pages: [page('a'), page('b')] };
  const visited = [];
  const rotation = createPageRotation(id => visited.push(id), clock);
  rotation.update(dashboard, 'a', true);
  rotation.setInteracting(true);
  rotation.update(dashboard, 'b', true);
  rotation.manualNavigation();
  rotation.setInteracting(false);
  rotation.setTransitioning(true);
  after(2000);
  assert.equal(rotation.remainingMs(), 1000);
  rotation.setTransitioning(false);
  after(1000);
  assert.deepEqual(visited, ['a']);
});

test('gives a new page its display time after a longer page transition ends', context => {
  const { clock, after } = panelClock(context);
  const dashboard = { rotation: { enabled: true }, pages: [page('a', true, 1), page('b', true, 1)] };
  const visited = [];
  const rotation = createPageRotation(id => {
    visited.push(id);
    rotation.setTransitioning(true);
    rotation.update(dashboard, id, true);
  }, clock);
  rotation.update(dashboard, 'a', true);
  after(1000);
  assert.deepEqual(visited, ['b']);
  after(2000);
  assert.deepEqual(visited, ['b']);
  rotation.setTransitioning(false);
  after(999);
  assert.deepEqual(visited, ['b']);
  after(1);
  assert.deepEqual(visited, ['b', 'a']);
});
