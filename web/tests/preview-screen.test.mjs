import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultPreviewScreen, fitPreviewScale, previewSize, stepPreviewScale } from '../src/preview-screen.ts';

test('can preview a phone screen in either orientation without a USB connection', () => {
  const portrait = previewSize(defaultPreviewScreen, 'portrait');
  assert.equal(portrait.width * 20, portrait.height * 9);
  assert.deepEqual(previewSize(defaultPreviewScreen, 'landscape'), { width: portrait.height, height: portrait.width });
});

test('uses the current connected screen and falls back to a standard screen after disconnect', () => {
  const screen = { width: 852, height: 393, orientation: 'landscape', density: 2.75,
    safeInsets: { top: 0, right: 0, bottom: 0, left: 20 } };
  assert.deepEqual(previewSize('connected', 'landscape', screen), { width: 852, height: 393 });
  assert.deepEqual(previewSize('connected', 'portrait', screen), { width: 393, height: 852 });
  assert.deepEqual(previewSize('connected', 'landscape', null), { width: 800, height: 360 });
});

test('fits or zooms the image of a custom screen while keeping its working dimensions', () => {
  const size = previewSize('custom', 'portrait', null, { width: 400, height: 700 });
  assert.deepEqual(size, { width: 400, height: 700 });
  const fit = fitPreviewScale(size, { width: 900, height: 560 });
  assert.equal(fit, 0.8);
  assert.equal(stepPreviewScale(fit, 'in'), 1);
  assert.equal(stepPreviewScale(1, 'out'), 0.8);
  assert.deepEqual(size, { width: 400, height: 700 });
});
