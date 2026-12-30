import assert from 'node:assert/strict';
import test from 'node:test';
import { layoutWidget, widgetViewport, worldLayers } from '../src/widget-layout.ts';

const layer = (id, properties = {}) => ({
  id, kind: 'rect', color: '#ffffff', x: 0, y: 0, w: 40, h: 20, open: [], ...properties,
});

const widget = (layers, properties = {}) => ({
  id: 'test-widget', name: 'Виджет', width: 200, height: 100, layers, ...properties,
});

const geometry = layers => layers.map(({ id, x, y, w, h }) => [id, x, y, w, h]);

test('a draft uses the same process reading for text and sizing regardless of EXE casing', () => {
  const metrics = { values: { 'process.watch:player.exe:ram': { value: 34, unit: 'МиБ' } } };
  const design = widget(['Player.EXE', 'player.exe'].map((exe, i) =>
    layer('ram-' + i, { kind: 'value', source: 'process.watch:' + exe + ':ram',
      widthMode: 'hug', fallback: '—', y: i * 20 })));
  const [mixed, lower] = layoutWidget(design, undefined, undefined, metrics);
  assert.ok(lower.w > layoutWidget(design)[1].w);
  assert.equal(mixed.w, lower.w);
});

test('a nested row wraps at the assigned width before a column shares the remaining height', () => {
  const design = widget([
    layer('col',{kind:'column',w:80,h:100}),
    layer('row',{kind:'row',parent:'col',widthMode:'fill',heightMode:'hug',wrap:true}),
    layer('a',{parent:'row',w:60}), layer('b',{parent:'row',w:60}),
    layer('rest',{parent:'col',heightMode:'fill'}),
  ]);
  assert.deepEqual(geometry(layoutWidget(design)).at(-1),['rest',0,40,40,60]);
});

test('a wrapping parent starts a new column after a nested row grows taller', () => {
  const design = widget([
    layer('col', { kind: 'column', w: 140, h: 60, wrap: true, clip: true }),
    layer('row', { kind: 'row', parent: 'col', widthMode: 'fill', heightMode: 'hug', wrap: true }),
    layer('a', { parent: 'row', w: 75 }), layer('b', { parent: 'row', w: 75 }),
    layer('footer', { parent: 'col', w: 60, h: 40 }),
  ]);
  assert.deepEqual(geometry(layoutWidget(design)), [
    ['col', 0, 0, 140, 60], ['row', 0, 0, 80, 40],
    ['a', 0, 0, 75, 20], ['b', 0, 20, 75, 20], ['footer', 80, 0, 60, 40],
  ]);
});

test('a wrapping row remeasures nested columns after each split', () => {
  const design = widget([
    layer('row', { kind: 'row', w: 60, h: 140, wrap: true }),
    layer('col', { kind: 'column', parent: 'row', heightMode: 'fill', widthMode: 'hug', wrap: true, h: 140 }),
    layer('a', { parent: 'col', w: 20, h: 75 }), layer('b', { parent: 'col', w: 20, h: 75 }),
    layer('end', { parent: 'row', w: 40, h: 60 }),
  ]);
  assert.deepEqual(geometry(layoutWidget(design)).at(-1), ['end', 0, 80, 40, 60]);
});

test('Fit and Stretch scale the same composition while Responsive lays out within the card', () => {
  const design = widget([layer('frame', { kind: 'group', x: 10, y: 5, widthMode: 'fill', heightMode: 'fill' })]);
  const wide = { ...design, mode: 'stretch' };
  const responsive = { ...design, mode: 'responsive' };

  assert.deepEqual(widgetViewport(design, 300, 240), { width: 200, height: 100, aspect: 'xMidYMid meet' });
  assert.deepEqual(widgetViewport(wide, 300, 240), { width: 200, height: 100, aspect: 'none' });
  assert.deepEqual(widgetViewport(responsive, 300, 240), { width: 300, height: 240, aspect: 'none' });
  assert.deepEqual(geometry(layoutWidget(design, 300, 240)), [['frame', 10, 5, 190, 95]]);
  assert.deepEqual(geometry(layoutWidget(wide, 300, 240)), [['frame', 10, 5, 190, 95]]);
  assert.deepEqual(geometry(layoutWidget(responsive, 300, 240)), [['frame', 10, 5, 290, 235]]);
});

test('a free group keeps local child offsets and excludes entire hidden subtrees', () => {
  const design = widget([
    layer('child', { parent: 'group', x: 2, y: 3, widthMode: 'fill' }),
    layer('hidden-child', { parent: 'hidden-group' }),
    layer('group', { kind: 'group', paddingLeft: 10, paddingRight: 20, paddingTop: 5, w: 100, h: 60 }),
    layer('hidden-group', { kind: 'group', hidden: true }),
    layer('locked', { locked: true }),
  ]);

  assert.deepEqual(geometry(layoutWidget(design)), [
    ['child', 12, 8, 68, 20], ['group', 0, 0, 100, 60], ['locked', 0, 0, 40, 20],
  ]);
});

test('nested rotation preserves each local rectangle center under the parent transform', () => {
  const design = widget([
    layer('nested', { parent: 'inner', x: 2, y: 1, w: 4, h: 2 }),
    layer('outer', { kind: 'group', x: 10, y: 20, w: 100, h: 60, rotation: 90 }),
    layer('inner', { kind: 'group', parent: 'outer', x: 10, y: 20, w: 20, h: 10, rotation: -90 }),
  ]);

  const layers = worldLayers(layoutWidget(design));
  assert.deepEqual(geometry(layers), [['nested', 57, 16, 4, 2], ['outer', 10, 20, 100, 60], ['inner', 55, 15, 20, 10]]);
  assert.deepEqual(layers.map(({ parent, rotation }) => [parent, rotation]), [['inner', 0], [undefined, 90], ['outer', 0]]);
});

test('a nested row and column align children on each axis within their padding', () => {
  const design = widget([
    layer('row', { kind: 'row', w: 200, h: 100, paddingLeft: 10, paddingRight: 20, paddingTop: 10,
      paddingBottom: 10, alignX: 'between', alignY: 'center', gap: 8 }),
    layer('column', { kind: 'column', parent: 'row', h: 60, paddingTop: 4, paddingLeft: 2,
      alignX: 'end', alignY: 'end', gap: 4 }),
    layer('small', { parent: 'column', x: 90, w: 10, h: 10 }),
    layer('large', { parent: 'column', w: 12, h: 12 }),
    layer('second', { parent: 'row', w: 50 }),
  ]);

  assert.deepEqual(geometry(layoutWidget(design)), [
    ['row', 0, 0, 200, 100], ['column', 10, 20, 40, 60], ['small', 30, 34, 10, 10],
    ['large', 28, 48, 12, 12], ['second', 130, 40, 50, 20],
  ]);
});

test('fill siblings share available space and redistribute it when limits apply', () => {
  const design = widget([
    layer('row', { kind: 'row', x: 10, h: 60, widthMode: 'fill', paddingLeft: 10, paddingRight: 10,
      paddingTop: 5, paddingBottom: 5, alignY: 'end', gap: 10 }),
    layer('fixed', { parent: 'row', w: 42, maxW: 40 }),
    layer('minimum', { parent: 'row', widthMode: 'fill', minW: 70, heightMode: 'fill', maxH: 35 }),
    layer('maximum', { parent: 'row', widthMode: 'fill', maxW: 30, minH: 25 }),
    layer('flexible', { parent: 'row', widthMode: 'fill', heightMode: 'fill' }),
  ], { mode: 'responsive' });

  assert.deepEqual(geometry(layoutWidget(design, 250, 100)), [
    ['row', 10, 0, 240, 60], ['fixed', 10, 35, 40, 20], ['minimum', 60, 20, 70, 35],
    ['maximum', 140, 30, 30, 25], ['flexible', 180, 5, 50, 50],
  ]);
});

test('a responsive row wraps to another line and distributes the lines on the cross axis', () => {
  const design = widget([
    layer('row', { kind: 'row', widthMode: 'fill', h: 90, wrap: true, gap: 5, alignY: 'between',
      paddingLeft: 5, paddingRight: 5, paddingTop: 10, paddingBottom: 10 }),
    layer('first', { parent: 'row', w: 60 }),
    layer('second', { parent: 'row', h: 10 }),
    layer('third', { parent: 'row', w: 55, h: 15 }),
  ], { mode: 'responsive' });

  assert.deepEqual(geometry(layoutWidget(design, 130, 100)), [
    ['row', 0, 0, 130, 90], ['first', 5, 10, 60, 20], ['second', 70, 10, 40, 10], ['third', 5, 65, 55, 15],
  ]);
  assert.deepEqual(geometry(layoutWidget(design, 220, 100)), [
    ['row', 0, 0, 220, 90], ['first', 5, 10, 60, 20], ['second', 70, 10, 40, 10], ['third', 115, 10, 55, 15],
  ]);
});

test('a container hugs the wrapped height of a nested fill-width row', () => {
  const design = widget([
    layer('outer', { kind: 'row', widthMode: 'fill', heightMode: 'hug', paddingLeft: 5, paddingRight: 5,
      paddingTop: 5, paddingBottom: 5, gap: 4 }),
    layer('header', { parent: 'outer', w: 50 }),
    layer('inner', { kind: 'row', parent: 'outer', widthMode: 'fill', heightMode: 'hug', wrap: true, gap: 4 }),
    layer('first', { parent: 'inner' }),
    layer('second', { parent: 'inner', w: 45, h: 15 }),
  ], { mode: 'responsive' });

  assert.deepEqual(geometry(layoutWidget(design, 150, 100)), [
    ['outer', 0, 0, 150, 49], ['header', 5, 5, 50, 20], ['inner', 59, 5, 86, 39],
    ['first', 0, 0, 40, 20], ['second', 0, 24, 45, 15],
  ]);
  assert.deepEqual(geometry(layoutWidget(design, 200, 100)), [
    ['outer', 0, 0, 200, 30], ['header', 5, 5, 50, 20], ['inner', 59, 5, 136, 20],
    ['first', 0, 0, 40, 20], ['second', 44, 0, 45, 15],
  ]);
});

test('hug text sizes use the presented reading and the fallback for disabled monitoring', () => {
  const design = widget([
    layer('title', { kind: 'value', source: 'gpu.temp', widthMode: 'hug', heightMode: 'hug',
      prefix: 'Температура ', fallback: '—', font: 20 }),
  ]);
  const metrics = { values: { 'gpu.temp': { value: 85, unit: '°C' } } };
  const disabled = { rules: { 'gpu.temp': { mode: 'off' } } };
  const [present] = layoutWidget(design, undefined, undefined, metrics);
  const [missing] = layoutWidget(design);
  const [off] = layoutWidget(design, undefined, undefined, metrics, disabled);

  assert.ok(present.w > missing.w);
  assert.equal(present.h, 26);
  assert.equal(off.w, missing.w);
});

test('a width limit on a hugging container recomputes its height after nested fill and wrap', () => {
  const design = widget([
    layer('outer', { kind: 'row', widthMode: 'hug', heightMode: 'hug', maxW: 60 }),
    layer('inner', { kind: 'row', parent: 'outer', widthMode: 'fill', heightMode: 'hug', wrap: true, gap: 5 }),
    layer('first', { parent: 'inner' }),
    layer('second', { parent: 'inner' }),
  ]);

  assert.deepEqual(geometry(layoutWidget(design)), [
    ['outer', 0, 0, 60, 45], ['inner', 0, 0, 60, 45], ['first', 0, 0, 40, 20], ['second', 0, 25, 40, 20],
  ]);
});

test('fill layers in separate wrapped lines share available height within their limits', () => {
  const design = widget([
    layer('row', { kind: 'row', w: 65, h: 100, paddingTop: 5, paddingBottom: 5, wrap: true, gap: 10 }),
    layer('first', { parent: 'row', w: 50, heightMode: 'fill', maxH: 30 }),
    layer('second', { parent: 'row', w: 50, heightMode: 'fill', minH: 20 }),
  ]);

  assert.deepEqual(geometry(layoutWidget(design)), [
    ['row', 0, 0, 65, 100], ['first', 0, 5, 50, 30], ['second', 0, 45, 50, 50],
  ]);
});
