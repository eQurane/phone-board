import assert from 'node:assert/strict';
import test from 'node:test';
import { observePageInteraction } from '../src/page-interaction.ts';

function dispatch(target, type, fields = {}) {
  const event = new Event(type);
  for (const [key, value] of Object.entries(fields)) Object.defineProperty(event, key, { value });
  target.dispatchEvent(event);
}

function touch(target, type, ...identifiers) {
  dispatch(target, type, { changedTouches: identifiers.map(identifier => ({ identifier })) });
}

test('rotation waits until the last touch ends or is cancelled even if scrolling cancels a pointer', () => {
  const surface = new EventTarget();
  const changes = [];
  const observer = observePageInteraction(surface, active => changes.push(active));
  touch(surface, 'touchstart', 1, 2);
  dispatch(surface, 'pointercancel', { pointerType: 'touch', pointerId: 1 });
  touch(surface, 'touchend', 1);
  assert.deepEqual(changes, [true]);
  touch(surface, 'touchcancel', 2);
  assert.deepEqual(changes, [true, false]);
  observer.dispose();
});

test('a preview handles release outside its surface, cancellation, window blur and disposal', () => {
  const window = new EventTarget();
  const surface = Object.assign(new EventTarget(), { ownerDocument: { defaultView: window } });
  const changes = [];
  const observer = observePageInteraction(surface, active => changes.push(active));
  dispatch(surface, 'pointerdown', { pointerType: 'mouse', pointerId: 1, button: 0 });
  dispatch(window, 'pointerup', { pointerType: 'mouse', pointerId: 1 });
  dispatch(surface, 'pointerdown', { pointerType: 'pen', pointerId: 2, button: 0 });
  dispatch(window, 'pointercancel', { pointerType: 'pen', pointerId: 2 });
  touch(surface, 'touchstart', 3);
  dispatch(window, 'blur', { target: surface });
  assert.deepEqual(changes, [true, false, true, false, true]);
  dispatch(window, 'blur');
  touch(surface, 'touchstart', 4);
  observer.reset();
  touch(surface, 'touchstart', 5);
  observer.dispose();
  touch(surface, 'touchstart', 6);
  assert.deepEqual(changes, [true, false, true, false, true, false, true, false, true, false]);
});

test('release still reaches the observer when a page change detaches the touch target', () => {
  const window = new EventTarget();
  const origin = new EventTarget();
  const changes = [];
  const observer = observePageInteraction(window, active => changes.push(active));
  dispatch(window, 'touchstart', { target: origin, changedTouches: [{ identifier: 1 }] });
  touch(origin, 'touchend', 1);
  assert.deepEqual(changes, [true, false]);
  observer.dispose();
});
