import assert from 'node:assert/strict';
import test from 'node:test';
import { panelPublication } from '../src/panel-publication.ts';

function createPanel() {
  let interacting = false;
  let transitioning = false;
  const applied = [];
  const tasks = new Set();
  const publication = panelPublication(layout => applied.push(layout.version), () => interacting || transitioning, task => {
    tasks.add(task);
    return () => tasks.delete(task);
  });
  return {
    applied, publication,
    receive: version => publication.receive({ version }),
    interact(active) {
      interacting = active;
      if (!active) publication.settle();
    },
    transition(active) {
      transitioning = active;
      if (!active) publication.settle();
    },
    runTasks() {
      for (const task of [...tasks]) {
        tasks.delete(task);
        task();
      }
    },
  };
}

test('an interrupted first Live Preview cannot suppress smaller publication numbers', () => {
  const panel = createPanel();
  panel.receive(1);
  panel.publication.target(2 ** 52);
  panel.publication.target(2);
  panel.receive(2);
  panel.receive(2 ** 52);
  assert.deepEqual(panel.applied,[1,2]);
});

test('exit cancels an undeliverable publication and returns to the working copy', () => {
  const panel = createPanel();
  panel.receive(1);
  panel.publication.target(2 ** 52);
  panel.receive(2 ** 52);
  panel.publication.target(2);
  panel.publication.target(1,true);
  panel.receive(1);
  assert.deepEqual(panel.applied,[1,2 ** 52,1]);
});

test('a panel applies a publication immediately when idle', () => {
  const panel = createPanel();
  panel.receive(1);
  panel.receive(3);
  panel.receive(2);
  panel.receive(3);
  assert.deepEqual(panel.applied, [1, 3]);
});

test('the latest publication waits for release handlers and the resulting transition', () => {
  const panel = createPanel();
  panel.receive(1);
  panel.interact(true);
  panel.receive(2);
  panel.receive(4);
  panel.receive(3);
  assert.deepEqual(panel.applied, [1]);

  panel.interact(false);
  panel.receive(5);
  assert.deepEqual(panel.applied, [1]);

  panel.transition(true);
  panel.runTasks();
  assert.deepEqual(panel.applied, [1]);
  panel.transition(false);
  panel.runTasks();
  assert.deepEqual(panel.applied, [1, 5]);
});

test('a later announcement supersedes a staged publication even while its files are still loading', () => {
  const panel = createPanel();
  panel.receive(1);
  panel.interact(true);
  panel.receive(2);
  panel.publication.target(4);
  panel.receive(3);
  panel.interact(false);
  panel.runTasks();
  assert.deepEqual(panel.applied, [1]);
  panel.receive(4);
  assert.deepEqual(panel.applied, [1,4]);
});

test('reconnect waits for a fresh publication after discarding an interrupted update', () => {
  const panel = createPanel();
  panel.receive(1);
  panel.interact(true);
  panel.receive(2);
  panel.interact(false);
  panel.publication.disconnect();
  panel.runTasks();
  assert.deepEqual(panel.applied, [1]);
  panel.receive(3);
  assert.deepEqual(panel.applied, [1, 3]);
});
