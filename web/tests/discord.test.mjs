import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { discordVoiceActions, voiceControl } from '../src/discord.ts';

const voice = { status: 'connected', mute: true, deaf: false, revision: 7, channel: 'Общий' };

test('standalone Discord controls bind labels and explicit targets to the same snapshot', () => {
  const [mic, audio] = discordVoiceActions.map(control => voiceControl(voice, control));
  assert.equal(mic.statusText, 'Выключен');
  assert.equal(mic.buttonText, 'Включить микрофон');
  assert.deepEqual(mic.command, { action: 'mute', value: false, revision: 7 });
  assert.equal(audio.statusText, 'Включён');
  assert.equal(audio.buttonText, 'Выключить звук');
  assert.deepEqual(audio.command, { action: 'deaf', value: true, revision: 7 });
});

test('missing or disconnected state never offers a stale Discord command', () => {
  for (const control of discordVoiceActions) {
    for (const state of [{ ...voice, status: 'waiting' }, { ...voice, [control.action]: null }]) {
      const result = voiceControl(state, control);
      assert.equal(result.statusText, 'Нет данных');
      assert.equal(result.command, null);
    }
  }
});
