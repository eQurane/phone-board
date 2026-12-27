import assert from 'node:assert/strict';
import test from 'node:test';
import { adjustRect, arrangeCards, clampRect } from '../src/geometry.ts';

const card = (id, rect) => ({ id, label: id, metric: 'cpu', color: '#70e3ba', bar: true, rect });

function overlaps(a, b) {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

test('places up to twelve cards without collisions within the field in either orientation', () => {
  for (const landscape of [false, true]) {
    for (let count = 1; count <= 12; count++) {
      const cards = Array.from({ length: count }, (_, index) => card(String(index)));
      const placed = arrangeCards(cards, landscape);
      assert.deepEqual(placed.map(item => item.id), cards.map(item => item.id));
      assert.equal(arrangeCards(placed, landscape), placed);
      for (const [index, { rect }] of placed.entries()) {
        assert.deepEqual(clampRect(rect), rect);
        assert(placed.slice(index + 1).every(item => !overlaps(rect, item.rect)));
      }
    }
  }
  const threeCards = [card('one'), card('two'), card('three')];
  assert(arrangeCards(threeCards, true).every(item => item.rect.y === 0));
  assert(arrangeCards(threeCards, false)[2].rect.y > 0);
});

test('preserves positioned cards and places a new card in a free slot when possible', () => {
  const left = card('left', { x: 0, y: 0, w: 155, h: 1000 });
  const right = card('right', { x: 305, y: 0, w: 695, h: 1000 });
  const placed = arrangeCards([left, right, card('new')], false);
  assert.equal(placed[0], left);
  assert.equal(placed[1], right);
  assert.deepEqual(placed[2].rect, { x: 155, y: 0, w: 150, h: 150 });

  const covering = card('covering', { x: 0, y: 0, w: 1000, h: 1000 });
  const layered = arrangeCards([covering, card('new')], true);
  assert.equal(layered[0], covering);
  assert.deepEqual(clampRect(layered[1].rect), layered[1].rect);
});

test('rounds and constrains numeric geometry', () => {
  assert.deepEqual(clampRect({ x: -3.3, y: 352.2, w: 100.9, h: 800.5 }), { x: 0, y: 199, w: 150, h: 801 });
  assert.deepEqual(clampRect({ x: 550.3, y: 2.4, w: 999.6, h: 259.8 }), { x: 0, y: 2, w: 1000, h: 260 });
});

test('moves and resizes on or off the grid without changing the opposite edge', () => {
  const base = { x: 53, y: 141, w: 201, h: 322 };
  assert.deepEqual(adjustRect(base, 9, 10, false, true), { x: 50, y: 150, w: 201, h: 322 });
  assert.deepEqual(adjustRect(base, 9.8, 10, false, false), { x: 63, y: 151, w: 201, h: 322 });
  assert.deepEqual(adjustRect(base, 25, 0, true, true), { x: 53, y: 141, w: 225, h: 322 });
  assert.deepEqual(adjustRect(base, -1500, 1500, true, true), { x: 53, y: 141, w: 150, h: 859 });
  assert.deepEqual(adjustRect(base, 1500, -1500, false, true), { x: 799, y: 0, w: 201, h: 322 });
});
