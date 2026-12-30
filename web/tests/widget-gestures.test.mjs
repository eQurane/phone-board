import assert from 'node:assert/strict';
import test from 'node:test';
import * as gestures from '../src/widget-gestures.ts';
import { layoutWidget, worldLayers } from '../src/widget-layout.ts';

const { canvasPoint, zoomAt } = gestures;
const layer = (id, x, y, w, h, extra = {}) => ({ id, kind: 'rect', color: '#87e9c7', open: [], x, y, w, h, ...extra });
const widget = (...layers) => ({ id: 'widget', name: 'GPU', width: 360, height: 200, layers });

test('zoom keeps the widget pixel under the pointer stationary', () => {
  const view = { x: 100, y: 80, scale: 2 };
  const cursor = { x: 160, y: 100 };
  const zoomed = zoomAt(view, cursor, 3);
  assert.deepEqual(zoomed, { x: 70, y: 70, scale: 3 });
  assert.deepEqual(canvasPoint(zoomed, cursor), { x: 30, y: 10 });
});

test('moving a selection maps the common gesture into each rotated parent', () => {
  const outer = layer('outer', 100, 100, 100, 60, { kind: 'group', rotation: 90 });
  const inside = layer('inside', 10, 20, 20, 10, { parent: 'outer' });
  const outside = layer('outside', 20, 45, 50, 25);
  const initial = widget(outer, inside, outside);
  const world = [outer, { ...inside, x: 145, y: 95, rotation: 90 }, outside];
  const next = gestures.transformLayers(initial, initial.layers, world, ['inside', 'outside'],
    { type: 'move', delta: { x: 10, y: -4 } });
  assert.deepEqual(next.layers, [outer, { ...inside, x: 6, y: 10 }, { ...outside, x: 30, y: 41 }]);
  assert.equal(gestures.transformLayers(initial, initial.layers, world, ['inside'], { type: 'move', delta: { x: 0, y: 0 } }), initial);
});

test('resizing a rotated layer with proportions locked preserves its opposite corner', () => {
  const shape = layer('shape', 100, 100, 80, 40, { rotation: 90 });
  const initial = widget(shape);
  const frame = { x: 100, y: 100, w: 80, h: 40, rotation: 90 };
  const next = gestures.transformLayers(initial, initial.layers, initial.layers, ['shape'], {
    type: 'resize', frame, handle: 'se', delta: { x: -9, y: 40 }, ratio: true,
  });
  assert.deepEqual(next.layers, [{ ...shape, x: 70, y: 110, w: 120, h: 60 }]);
});

test('proportional multi-resize uses a common scale limited by the tightest layer', () => {
  const design = widget(layer('a',0,0,20,20,{maxW:30}),layer('b',40,0,20,20));
  const next = gestures.transformLayers(design, design.layers, design.layers,['a','b'],{
    type:'resize',frame:gestures.selectionFrame(design.layers),handle:'se',delta:{x:60,y:20},ratio:true,
  });
  assert.deepEqual(next.layers.map(l=>[l.x,l.w,l.h]),[[0,30,30],[60,30,30]]);
});

test('rotating two selected elements turns their centers around the common pivot', () => {
  const left = layer('left', 10, 10, 20, 10);
  const right = layer('right', 50, 10, 20, 10);
  const initial = widget(left, right);
  const next = gestures.transformLayers(initial, initial.layers, initial.layers, ['left', 'right'], {
    type: 'rotate', pivot: { x: 40, y: 15 }, angle: 90,
  });
  assert.deepEqual(next.layers, [
    { ...left, x: 30, y: -10, rotation: 90 }, { ...right, x: 30, y: 30, rotation: 90 },
  ]);
});

test('group rotation preserves measured dimensions and spacing of fill layers', () => {
  const initial = { ...widget(
    layer('top', 100, 60, 30, 20, { widthMode: 'fill' }),
    layer('bottom', 100, 120, 100, 20),
  ), width: 200 };
  const layout = layoutWidget(initial);
  const rotated = gestures.transformLayers(initial, layout, worldLayers(layout), ['top', 'bottom'], {
    type: 'rotate', pivot: { x: 150, y: 100 }, angle: 90,
  });
  const [top, bottom] = layoutWidget(rotated);
  assert.deepEqual([top.w, bottom.w], [100, 100]);
  assert.deepEqual(gestures.center(top), { x: 180, y: 100 });
  assert.deepEqual(gestures.center(bottom), { x: 120, y: 100 });
});

test('dragging snaps to matching centers and to the hidden grid independently', () => {
  const frame = { x: 10, y: 10, w: 20, h: 12 };
  const peer = { x: 50, y: 50, w: 40, h: 16 };
  const delta = { x: 47, y: 9 };
  const snapped = gestures.alignDrag(frame, delta, [peer], 8, 4);
  assert.deepEqual(snapped.delta, { x: 50, y: 6 });
  assert.deepEqual(snapped.guides, [{ x1: 70, y1: 16, x2: 70, y2: 66 }]);
  assert.deepEqual(gestures.alignDrag(frame, delta, [peer], 0, 0), { delta, guides: [] });
});

test('a marquee selects a whole container as one item and can select a child on its own', () => {
  const outer = layer('outer', 10, 10, 100, 100, { kind: 'group', clip: true });
  const inner = layer('inner', 20, 20, 10, 10, { parent: 'outer' });
  const outside = layer('outside', 200, 50, 20, 20, { parent: 'outer' });
  const layers = [outer, inner, outside];
  assert.deepEqual(gestures.marqueeIds(layers, { x: 5, y: 5, w: 230, h: 120 }), ['outer']);
  assert.deepEqual(gestures.marqueeIds(layers, { x: 15, y: 15, w: 220, h: 60 }), ['inner']);
});

test('resizing a free group scales the relative position and size of its elements', () => {
  const outer = layer('outer', 10, 10, 100, 60, { kind: 'group' });
  const inner = layer('inner', 20, 10, 30, 20, { parent: 'outer' });
  const initial = widget(outer, inner);
  const world = [outer, { ...inner, x: 30, y: 20 }];
  const next = gestures.transformLayers(initial, initial.layers, world, ['outer'], {
    type: 'resize', frame: { ...outer, rotation: 0 }, handle: 'se', delta: { x: 50, y: 30 }, ratio: true,
  });
  assert.deepEqual(next.layers, [
    { ...outer, w: 150, h: 90 }, { ...inner, x: 30, y: 15, w: 45, h: 30 },
  ]);
});

test('a rotated resize handle snaps along the axis it can move', () => {
  const frame = { x: 0, y: 0, w: 80, h: 40, rotation: 90 };
  const peer = { x: 100, y: 75, w: 20, h: 20 };
  assert.deepEqual(gestures.alignResize(frame, { x: 4, y: 13 }, 'e', [peer], 8, 4), { x: 4, y: 15 });
});

test('Alt distances include all four gaps from a layer to its containing background', () => {
  const shape = { x: 12, y: 7, w: 30, h: 20 };
  const background = { x: 0, y: 0, w: 70, h: 40 };
  assert.deepEqual(gestures.measureGap(shape, background).map(line => line.distance), [12, 28, 7, 13]);
});
