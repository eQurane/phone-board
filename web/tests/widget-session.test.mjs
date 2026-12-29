import assert from 'node:assert/strict';
import test from 'node:test';
import { newWidget } from '../src/widgets.ts';
import { startSession, editWidget, travelWidget } from '../src/widget-session.ts';
import { testMetrics } from '../src/widget-preview-data.ts';

test('manual GPU readings are local, distinguish missing data from zero and feed charts', () => {
  const live = {cpu:10, ram:20, usedMiB:1, totalMiB:2, values:{gpu:{value:0, unit:'%'}}};
  const sample = testMetrics({'gpu':'95', 'gpu.temp':'85', cpu:'0', ram:''}, live);
  assert.equal(sample.values.gpu.value, 95);
  assert.equal(sample.values.gpu.series.at(-1)[1], 95);
  assert.equal(sample.values['gpu.temp'].unit, '°C');
  assert.equal(sample.values['gpu.temp'].value, 85);
  assert.equal(sample.values.cpu.value, 0);
  assert.equal(sample.values.ram.value, null);
  assert.equal(live.values.gpu.value, 0);
});

test('a gesture is one action, undo keeps 100 actions and branching drops redo', () => {
  const original = newWidget();
  let session = startSession(original);
  for (let i = 1; i <= 101; i++) {
    session = editWidget(session, {...original, width: i}, []);
  }
  for (let i = 0; i < 101; i++) session = travelWidget(session, 'undo');
  assert.equal(session.widget.width, 1);
  session = travelWidget(session, 'redo');
  assert.equal(session.widget.width, 2);
  session = editWidget(session, {...original, name:'G'}, [], 1);
  session = editWidget(session, {...original, name:'GPU'}, [], 1);
  assert.equal(travelWidget(session,'redo').widget.name, 'GPU');
  assert.equal(travelWidget(session,'undo').widget.width, 2);
  assert.equal(original.width, 360);
});
