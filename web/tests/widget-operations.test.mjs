import assert from 'node:assert/strict';
import test from 'node:test';
import { copyLayers, moveLayers, runAction } from '../src/widget-operations.ts';
import { layoutWidget, worldLayers } from '../src/widget-layout.ts';

const layer = (id, fields = {}) => ({
  id, kind: 'rect', color: '#ffffff', open: [], x: 0, y: 0, w: 10, h: 10, ...fields,
});

const widget = (...layers) => ({ id: 'widget', name: 'GPU', width: 320, height: 180, layers });

test('grouping fill siblings and ungrouping their row preserve the visible widths', () => {
  const design = widget(layer('row',{kind:'row',w:80}),
    layer('a',{parent:'row',widthMode:'fill'}),layer('b',{parent:'row',widthMode:'fill'}));
  for (const result of [runAction(design,['a','b'],'group'),runAction(design,['row'],'ungroup')]) {
    const rects = worldLayers(layoutWidget(result.widget)).filter(l=>l.kind==='rect');
    assert.deepEqual(rects.map(l=>[l.x,l.w]),[[0,40],[40,40]]);
  }
});

test('delete removes an entire selected branch and protects locks above and below it', () => {
  const initial = widget(
    layer('free', { kind: 'group' }), layer('child', { parent: 'free' }),
    layer('protected', { kind: 'group' }), layer('locked-child', { parent: 'protected', locked: true }),
    layer('locked', { kind: 'group', locked: true }), layer('protected-child', { parent: 'locked' }),
  );

  const result = runAction(initial, ['free', 'protected', 'protected-child'], 'delete');

  assert.deepEqual(result.widget.layers.map(item => item.id), ['protected', 'locked-child', 'locked', 'protected-child']);
  assert.deepEqual(result.ids, ['protected', 'protected-child']);
});

test('duplicate and paste give complete branches new IDs and offset their roots once', () => {
  const initial = widget(
    layer('outer', { kind: 'group', x: 20 }),
    layer('inner', { kind: 'group', parent: 'outer', x: 4 }),
    layer('child', { parent: 'inner', x: 2 }),
  );

  for (const result of [runAction(initial, ['inner', 'child'], 'duplicate'),
    runAction(initial, [], 'paste', copyLayers(initial, ['inner', 'child']))]) {
    assert.equal(result.ids.length, 1);
    const introduced = result.widget.layers.filter(item => !initial.layers.some(previous => previous.id === item.id));
    assert.equal(introduced.length, 2);
    const [branch, child] = introduced;
    assert.deepEqual([branch.id, branch.parent, branch.x, branch.y], [result.ids[0], 'outer', 14, 10]);
    assert.deepEqual([child.parent, child.x, child.y], [branch.id, 2, 0]);
  }
});

test('dragging a branch changes sibling order and preserves its children', () => {
  const initial = widget(
    layer('outer', { kind: 'row' }),
    layer('first', { kind: 'group', parent: 'outer' }), layer('child', { parent: 'first' }),
    layer('second', { parent: 'outer' }),
  );

  const reordered = moveLayers(initial, ['first'], 'second', 'after').widget;
  assert.deepEqual(reordered.layers.filter(item => item.parent === 'outer').map(item => item.id), ['second', 'first']);
  assert.equal(reordered.layers.find(item => item.id === 'child').parent, 'first');
  assert.equal(moveLayers(reordered, ['first'], 'child', 'after').widget, reordered);
});

test('dragging into and out of a rotated free group preserves canvas position and rotation', () => {
  const initial = widget(
    layer('outer', { kind: 'group', x: 20, y: 30, w: 100, h: 60, rotation: 90, paddingLeft: 3, paddingTop: 4 }),
    layer('item', { x: 80, y: 70, rotation: 30 }),
  );

  const nested = moveLayers(initial, ['item'], 'outer', 'inside').widget;
  const item = nested.layers.find(layer => layer.id === 'item');
  assert.deepEqual([item.parent, item.x, item.y, item.rotation], ['outer', 57, 6, -60]);

  const extracted = moveLayers(nested, ['item'], undefined, 'inside').widget.layers.find(layer => layer.id === 'item');
  assert.deepEqual([extracted.parent, extracted.x, extracted.y, extracted.rotation], [undefined, 80, 70, 30]);
});

test('group and ungroup retain sibling coordinates within a nested container', () => {
  const initial = widget(
    layer('outer', { kind: 'group', x: 5, y: 7 }),
    layer('a', { parent: 'outer', x: 4, y: 6 }), layer('b', { parent: 'outer', x: 22, y: 9 }),
  );

  const grouped = runAction(initial, ['a', 'b'], 'group');
  assert.equal(grouped.ids.length, 1);
  const group = grouped.widget.layers.find(layer => layer.id === grouped.ids[0]);
  assert.deepEqual([group.kind, group.parent, group.x, group.y, group.w, group.h], ['group', 'outer', 4, 6, 28, 13]);
  const nested = grouped.widget.layers.find(layer => layer.id === 'b');
  assert.deepEqual([nested.parent, nested.x, nested.y], [group.id, 18, 3]);

  const restored = runAction(grouped.widget, grouped.ids, 'ungroup');
  assert.deepEqual(restored.ids, ['a', 'b']);
  assert.deepEqual(restored.widget.layers.map(({ id, parent, x, y }) => [id, parent, x, y]),
    [['outer', undefined, 5, 7], ['a', 'outer', 4, 6], ['b', 'outer', 22, 9]]);
});

test('center alignment keeps the measured width when moving a free fill layer', () => {
  const design = {...widget(layer('a',{w:20}),layer('b',{x:40,widthMode:'fill'})),width:80};
  const aligned = runAction(design,['a','b'],'align-center').widget;
  assert.deepEqual(layoutWidget(aligned).map(l=>l.x+l.w/2),[40,40]);
});

test('distribute gives different-width layers equal horizontal gaps, ignoring hidden layers', () => {
  const initial = widget(
    layer('a'), layer('b', { x: 15, w: 20 }), layer('c', { x: 80 }), layer('hidden', { x: 200, hidden: true }),
  );

  const result = runAction(initial, ['a', 'b', 'c', 'hidden'], 'distribute-horizontal');
  assert.deepEqual(result.widget.layers.map(layer => layer.x), [0, 35, 80, 200]);
});

test('right alignment uses the visible value width when the layer hugs its contents', () => {
  const initial = widget(
    layer('value', { kind: 'value', source: 'gpu', font: 10, precision: 0, widthMode: 'hug' }), layer('fixed', { x: 100 }),
  );
  const metrics = { values: { gpu: { value: 95, unit: '%' } } };

  const result = runAction(initial, ['value', 'fixed'], 'align-right', undefined, { metrics });
  assert.deepEqual(result.widget.layers.map(layer => layer.x), [84, 100]);
});
