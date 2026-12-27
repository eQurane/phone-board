import assert from 'node:assert/strict';
import test from 'node:test';
import { createPageSwipe } from '../src/swipe-navigation.ts';

const pages = ['first', 'second', 'last'].map(id => ({ id }));
const start = { clientX: 200, clientY: 100 };

test('follows the pointer left and wraps from the last page to the first on release', () => {
  const swipe = createPageSwipe(pages, 'last', start, 400);
  assert.deepEqual(swipe.move({ clientX: 120, clientY: 102 }), {
    sourcePageId: 'last', targetPageId: 'first', direction: 'next', offset: -0.2,
  });
  assert.equal(swipe.finish({ clientX: 80, clientY: 102 }), 'first');
});

test('keeps vertical scrolling after the pointer crosses the horizontal commit distance', () => {
  const swipe = createPageSwipe(pages, 'second', start, 400);
  assert.equal(swipe.move({ clientX: 202, clientY: 122 }), undefined);
  assert.equal(swipe.move({ clientX: 340, clientY: 160 }), undefined);
  assert.equal(swipe.finish({ clientX: 340, clientY: 160 }), undefined);
});

test('follows the pointer right and wraps from the first page to the last on release', () => {
  const swipe = createPageSwipe(pages, 'first', start, 400);
  assert.deepEqual(swipe.move({ clientX: 280, clientY: 102 }), {
    sourcePageId: 'first', targetPageId: 'last', direction: 'previous', offset: 0.2,
  });
  assert.equal(swipe.finish({ clientX: 320, clientY: 102 }), 'last');
});

test('cancels a swipe released near the starting point in either direction', () => {
  for (const sign of [-1, 1]) {
    const swipe = createPageSwipe(pages, 'second', start, 400);
    assert.ok(swipe.move({ clientX: start.clientX + sign * 120, clientY: start.clientY }));
    assert.equal(swipe.finish({ clientX: start.clientX + sign * 24, clientY: start.clientY }), undefined);
  }
});

test('does not start a swipe on a single-page dashboard', () => {
  assert.equal(createPageSwipe(pages.slice(0, 1), 'first', start, 400), null);
});
