import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { discordVoiceActions, voiceControl, discordParts } from '../src/discord.ts';
import { discordPanelProtocol, editCards, hasDiscordCards, isDirty, isLayout, layoutForPublication, panelProtocol,
  panelVisibility, parsePanelUpdate, readingFor, receiveLayout, recordEdit, travelHistory } from '../src/model.ts';
import { mediaCommands } from '../src/media-commands.ts';

const voice = { status: 'connected', mute: true, deaf: false, revision: 7, channel: 'Общий' };
const card = { id: 'voice', label: 'Звонок', metric: 'discord.voice', color: '#a9a3fa', bar: false };
const cpu = { ...card, id: 'cpu', metric: 'cpu', bar: true };
const page = (id, cards) => ({ id, name: id, cards });
const layout = { version: 3, dashboards: {
  portrait: { pages: [page('overview', [cpu]), page('call', [card])] },
  landscape: { pages: [page('wide-call', [{ ...card, id: 'wide-voice' }])] },
} };

test('Discord section edits stay on their page and survive publication and undo', () => {
  assert.deepEqual(discordParts(card), ['channel', 'controls', 'members']);
  const draft = receiveLayout(null, layout);
  const parts = ['volume', 'controls', 'channel'];
  const edit = current => editCards(current, 'landscape', cards => cards.map(c => ({ ...c, parts })), 'wide-call');
  const history = recordEdit({ draft, past: [], future: [] }, edit, 'landscape');
  assert.ok(isDirty(history.draft));
  assert.equal(isDirty(travelHistory(history, 'undo').draft), false);

  const sent = layoutForPublication(history.draft);
  assert.ok(isLayout(sent));
  assert.equal(sent.dashboards.portrait.pages[1].cards[0].parts, undefined);
  assert.deepEqual(sent.dashboards.landscape.pages[0].cards[0].parts, parts);
  const portraitOnly = { version: sent.version, dashboards: {
    portrait: sent.dashboards.portrait, landscape: { pages: [page('wide', [])] },
  } };
  assert.equal(panelProtocol, 6);
  assert.equal(discordPanelProtocol, 7);
  assert.equal(hasDiscordCards(portraitOnly), true);
  assert.equal(hasDiscordCards(portraitOnly, 'portrait'), true);
  assert.equal(hasDiscordCards(portraitOnly, 'landscape'), false);
  assert.equal(hasDiscordCards({ ...portraitOnly, dashboards: {
    ...portraitOnly.dashboards, portrait: { pages: [page('overview', [cpu])] },
  } }), false);
  for (const invalid of [{ parts: [] }, { parts: ['volume', 'volume'] }, { parts: ['invalid'] },
    { chart: true }, { metric: 'discord.mute', parts }, { metric: 'discord.invalid' }]) {
    const changed = editCards(draft, 'portrait', () => [{ ...card, ...invalid }], 'call');
    assert.equal(isLayout(layoutForPublication(changed)), false);
  }
});

test('Discord visibility follows installed pages and does not request sensor readings', () => {
  const intersecting = new Set(['cpu', 'voice', 'wide-voice']);
  assert.deepEqual(panelVisibility(layout, true, intersecting, 'portrait', 'overview').cards, ['cpu']);
  assert.deepEqual(panelVisibility(layout, true, intersecting, 'portrait', 'call').cards, ['voice']);
  assert.deepEqual(panelVisibility(layout, true, intersecting, 'portrait', 'call', 'overview').cards, ['voice', 'cpu']);
  assert.deepEqual(panelVisibility(layout, true, intersecting, 'landscape', 'wide-call').cards, ['wide-voice']);
  assert.deepEqual(panelVisibility(layout, false, intersecting, 'portrait', 'call').cards, []);
  const metrics = { cpu: 1, ram: 1, usedMiB: 1, totalMiB: 100, values: { 'discord.voice': { value: 1, unit: '' } } };
  assert.equal(readingFor(card, metrics), undefined);
});

test('migration accepts a legacy single-page Discord layout and preserves ordered sections', () => {
  const parts = ['connection', 'channel'];
  const update = parsePanelUpdate(JSON.stringify({ type: 'layout', layout: { version: 5, cards: [{ ...card, parts }] } }));
  for (const view of ['portrait', 'landscape']) {
    assert.deepEqual(update.layout.dashboards[view].pages[0].cards[0].parts, parts);
  }
});

test('Discord bridge limits participants, excludes arbitrary image sources and validates numbers', () => {
  const member = { id:'123',name:'Алекс',self:true,bot:false,speaking:false,mute:true,deaf:false,localMute:false,volume:95 };
  const discord = { ...voice, username:'Алекс', guild:null, memberCount:1, members:[member], volume:102,
    elapsed:18, ping:23, averagePing:21.5, pings:[20,23] };
  const parse = change => parsePanelUpdate(JSON.stringify({ type:'discord', version:3, discord:{...discord,...change} }));
  assert.deepEqual(parse({}).discord,discord);
  for (const invalid of [{ volume:201 }, { pings:[-1] }, { pings:Array(21).fill(1) },
    {members:[member,member]}, {members:[{...member,avatar:'https://example.com/image'}]},
    {members:[{...member,volume:201}]}, {revision:-1}]) assert.equal(parse(invalid),null);
});

test('Discord and media share a command sequence, routing feedback only to the requesting card', () => {
  const messages = [], feedback = [];
  const commands = mediaCommands(message => !!messages.push(message), (...args) => feedback.push(args));
  commands.send('mixer',3,{action:'mute',target:'master',value:1});
  const command = { action:'memberVolume', target:'123', value:145, revision:7 };
  commands.send(card.id,3,command);
  assert.deepEqual(messages[1], {type:'discordCommand',card:card.id,id:2,version:3,...command});
  commands.acknowledge(2,false);
  commands.reset();
  commands.acknowledge(1,true);
  assert.deepEqual(feedback,[['voice','failed']]);
});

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
