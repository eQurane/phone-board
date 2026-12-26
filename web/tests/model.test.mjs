import assert from 'node:assert/strict';
import test from 'node:test';
import { confirmPublication, isAgentState, isDirty, isLayout, moveCard, parsePanelUpdate, receiveLayout } from '../src/model.ts';

const cpu = { id: 'cpu', label: 'Процессор', metric: 'cpu', color: '#70e3ba', bar: true };
const ram = { id: 'ram', label: 'Оперативная память', metric: 'ram', color: '#a9a3fa', bar: true };
const saved = { version: 4, cards: [cpu, ram] };
const metrics = { cpu: 28.5, ram: 50, usedMiB: 1024, totalMiB: 2048 };

test('accepts the initial agent state and rejects invalid layouts', () => {
  assert.ok(isAgentState({ layout: saved, metrics: null, adb: 'ADB не найден', paired: false, connected: false, pending: null }));
  assert.ok(isLayout(saved));
  assert.ok(!isLayout({ ...saved, cards: [] }));
  assert.ok(!isLayout({ ...saved, cards: [cpu, cpu] }));
  assert.ok(!isLayout({ ...saved, cards: [{ ...cpu, label: '  ' }] }));
  assert.ok(!isLayout({ ...saved, cards: [{ ...cpu, label: 'a'.repeat(33) }] }));
  assert.ok(!isLayout({ ...saved, cards: [{ ...cpu, id: 'x'.repeat(48) }] }));
  assert.ok(!isLayout({ ...saved, cards: [{ ...cpu, color: '#aba' }] }));
  assert.ok(!isLayout({ ...saved, cards: Array.from({ length: 13 }, (_, i) => ({ ...cpu, id: `cpu-${i}` })) }));
});

test('parses Android message strings and ignores malformed input', () => {
  for (const update of [{ type: 'layout', layout: saved }, { type: 'metrics', metrics }, { type: 'offline' }]) {
    assert.deepEqual(parsePanelUpdate(JSON.stringify(update)), update);
  }
  assert.equal(parsePanelUpdate({ type: 'offline' }), null);
  assert.equal(parsePanelUpdate('{'), null);
  assert.equal(parsePanelUpdate('{"type":"else"}'), null);
  assert.equal(parsePanelUpdate(JSON.stringify({ type: 'metrics', metrics: { ...metrics, cpu: 101 } })), null);
});

test('keeps edits when polling observes an updated version', () => {
  const draft = { saved, cards: [{ ...cpu, label: 'Загрузка CPU' }, ram] };
  const latest = { version: 5, cards: [ram] };
  assert.deepEqual(receiveLayout(null, saved), { saved, cards: saved.cards });
  assert.deepEqual(receiveLayout({ saved, cards: saved.cards }, latest), { saved: latest, cards: latest.cards });
  assert.deepEqual(receiveLayout(draft, latest), { saved: latest, cards: draft.cards });
  assert.strictEqual(receiveLayout(draft, { ...saved, version: 3 }), draft);
  assert.ok(isDirty(draft));
});

test('publishing retains edits made while the request was pending', () => {
  const sent = { version: 4, cards: [{ ...cpu, bar: false }, ram] };
  const draft = { saved, cards: [sent.cards[0], { ...ram, label: 'Память' }] };
  const result = confirmPublication(draft, sent);
  assert.deepEqual(result.saved, { ...sent, version: 5 });
  assert.strictEqual(result.cards, draft.cards);
  assert.ok(isDirty(result));
  assert.ok(!isDirty(confirmPublication({ saved, cards: sent.cards }, sent)));
});

test('moves a card without mutating the original order', () => {
  assert.deepEqual(moveCard(saved.cards, 0, 1), [ram, cpu]);
  assert.deepEqual(saved.cards, [cpu, ram]);
  assert.strictEqual(moveCard(saved.cards, -1, 1), saved.cards);
  assert.strictEqual(moveCard(saved.cards, 0, 2), saved.cards);
});
