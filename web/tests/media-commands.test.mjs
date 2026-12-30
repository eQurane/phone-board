import assert from 'node:assert/strict';
import test from 'node:test';
import { mediaCommands } from '../src/media-commands.ts';

const seek = { action: 'seek', target: 'player-1', value: 4000 };
const mute = { action: 'mute', target: 'master', value: 1 };

test('sends the published layout version and monotonic ids, and acknowledges only the current request on each card', () => {
  const outgoing = [];
  const feedback = [];
  const commands = mediaCommands(message => !!outgoing.push(message), (...entry) => feedback.push(entry));
  commands.send('player', 4, seek);
  commands.send('mixer', 4, mute);
  commands.send('player', 5, { ...seek, value: 5000 });
  assert.deepEqual(outgoing, [
    { type: 'command', card:'player', id: 1, version: 4, ...seek },
    { type: 'command', card:'mixer', id: 2, version: 4, ...mute },
    { type: 'command', card:'player', id: 3, version: 5, ...seek, value: 5000 },
  ]);

  commands.acknowledge(1, false);
  commands.acknowledge(2, false);
  commands.acknowledge(3, true);
  commands.acknowledge(2, true);
  assert.deepEqual(feedback, [['mixer', 'failed'], ['player', undefined]]);

  commands.send('mixer', 5, mute);
  commands.acknowledge(4, true);
  assert.deepEqual(feedback.at(-1), ['mixer', undefined]);
});

test('reports bridge failure or timeout, and does not replay commands across disconnects', ({ mock }) => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const outgoing = [];
  const feedback = [];
  let connected = true;
  const commands = mediaCommands(message => {
    if (!connected) return false;
    outgoing.push(message);
    return true;
  }, (...entry) => feedback.push(entry), 100);

  commands.send('player', 6, seek);
  mock.timers.tick(100);
  assert.deepEqual(feedback, [['player', 'timeout']]);
  commands.acknowledge(1, true);
  assert.deepEqual(feedback.at(-1), ['player', undefined]);

  commands.send('player', 6, seek);
  commands.reset();
  mock.timers.tick(200);
  commands.acknowledge(2, false);
  assert.equal(feedback.length, 2);

  connected = false;
  commands.send('mixer', 6, mute);
  mock.timers.tick(200);
  assert.deepEqual(feedback.at(-1), ['mixer', 'failed']);
  assert.deepEqual(outgoing.map(message => message.id), [1, 2]);

  connected = true;
  commands.send('mixer', 7, mute);
  commands.acknowledge(4, true);
  assert.deepEqual(outgoing.map(message => message.id), [1, 2, 4]);
  assert.deepEqual(feedback.at(-1), ['mixer', undefined]);
});
