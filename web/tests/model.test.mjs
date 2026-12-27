import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cardsForView, confirmPublication, defaultMonitoring, editCards, formatMediaTime, formatMetricNumber, initialView,
  isAgentState, isDirty, isLayout,
  isMetrics, layoutForPublication, mergeMonitoring, monitoringInterval, monitoringRule, moveCard, panelVisibility,
  parsePanelUpdate, readingFor, receiveLayout, recordEdit, requiredPanelProtocol, travelHistory,
} from '../src/model.ts';

const cpu = { id: 'cpu', label: 'Процессор', metric: 'cpu', color: '#70e3ba', bar: true };
const ram = { id: 'ram', label: 'Оперативная память', metric: 'ram', color: '#a9a3fa', bar: true };
const saved = { version: 4, cards: [cpu, ram] };
const metrics = { cpu: 28.5, ram: 50, usedMiB: 1024, totalMiB: 2048 };
const gpu = { id: 'gpu', label: 'Загрузка GPU', metric: 'gpu', color: '#78cffe', bar: true };
const watched = { id: 'watch', label: 'Процесс', metric: 'process.watch', process: 'Chrome.exe', color: '#f0a4cd', bar: false };
const media = {
  player: { id: 'media-1', title: 'Трек', artist: 'Исполнитель', playing: true, positionMs: 2000, durationMs: 123_456, controls: ['pause', 'seek'] },
  mixer: {
    master: { id: 'master', label: 'Общая громкость', volume: 40, muted: false },
    apps: [{ id: 'app-1', label: 'Приложение', volume: 0, muted: true }],
  },
};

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

test('accepts live media, unavailable sources, spectrum frames and acknowledgements', () => {
  const unavailable = { player: null, mixer: null };
  const state = { layout: saved, metrics, adb: '', paired: true, connected: true, panelProtocol: 3, pending: null };
  for (const current of [media, unavailable, null, undefined]) assert.ok(isAgentState({ ...state, media: current }));

  const bins = Array.from({ length: 32 }, (_, index) => Math.round(index * 255 / 31));
  for (const update of [
    { type: 'media', media }, { type: 'media', media: unavailable },
    { type: 'spectrum', bins }, { type: 'spectrum', bins: [] },
    { type: 'ack', id: 1, ok: true }, { type: 'ack', id: 2, ok: false },
  ]) assert.deepEqual(parsePanelUpdate(JSON.stringify(update)), update);

  for (const invalid of [
    { ...media, player: { ...media.player, controls: [1] } },
    { ...media, player: { ...media.player, positionMs: -1 } },
    { ...media, mixer: { ...media.mixer, master: { ...media.mixer.master, volume: 101 } } },
    { ...media, mixer: { ...media.mixer, apps: [null] } },
    { player: null },
  ]) {
    assert.ok(!isAgentState({ ...state, media: invalid }));
    assert.equal(parsePanelUpdate(JSON.stringify({ type: 'media', media: invalid })), null);
  }

  for (const invalid of [
    { type: 'spectrum', bins: [255] }, { type: 'spectrum', bins: [...bins.slice(1), 256] },
    { type: 'spectrum', bins: [...bins.slice(1), 2.5] }, { type: 'ack', id: 0, ok: true },
    { type: 'ack', id: '1', ok: true }, { type: 'ack', id: 3, ok: 1 },
  ]) assert.equal(parsePanelUpdate(JSON.stringify(invalid)), null);
});

test('requires protocol 3 for media cards and fixed rotation while keeping older layouts compatible', () => {
  assert.equal(requiredPanelProtocol([cpu, ram], 'auto'), 1);
  assert.equal(requiredPanelProtocol([cpu, gpu], 'auto'), 2);
  assert.equal(requiredPanelProtocol([cpu], 'portrait'), 3);
  for (const metric of ['media.player', 'media.mixer', 'media.spectrum']) {
    const card = { ...cpu, metric, bar: false };
    assert.ok(isLayout({ ...saved, cards: [card] }));
    assert.equal(requiredPanelProtocol([card], 'auto'), 3);
  }
});

test('formats media time with optional hours and ignores partial seconds', () => {
  assert.equal(formatMediaTime(0), '0:00');
  assert.equal(formatMediaTime(785_900), '13:05');
  assert.equal(formatMediaTime(3_665_010), '1:01:05');
});

test('accepts catalog metrics and preserves exact watched process names', () => {
  const layout = { version: 5, cards: [gpu, watched, { ...watched, id: 'watch2', process: 'notepad.exe' }] };
  const catalog = [{ id: gpu.metric, label: gpu.label, group: 'GPU', color: gpu.color, bar: gpu.bar }];
  const state = { layout, catalog, metrics, adb: '', paired: true, connected: true, panelProtocol: 1, pending: null };
  assert.ok(isAgentState(state));
  assert.ok(isAgentState({ ...state, connected: false, panelProtocol: null }));
  assert.ok(!isAgentState({ ...state, catalog: [...catalog, ...catalog] }));
  assert.deepEqual(parsePanelUpdate(JSON.stringify({ type: 'layout', layout })), { type: 'layout', layout });

  for (const process of [undefined, '', ' Chrome.exe', 'Chrome.exe ', 'c:\\Chrome.exe', 'a\nb', '?.exe', '😀'.repeat(81)]) {
    assert.ok(!isLayout({ ...layout, cards: [{ ...watched, process }] }));
  }
  assert.ok(isLayout({ ...layout, cards: [{ ...watched, process: '😀'.repeat(80) }] }));
  assert.ok(!isLayout({ ...layout, cards: [{ ...gpu, process: watched.process }] }));
  assert.ok(!isLayout({ ...layout, cards: [{ ...gpu, metric: 'GPU' }] }));
  assert.ok(isLayout({ ...layout, cards: [{ ...gpu, metric: 'custom.metric_1' }] }));
  assert.ok(!isDirty({ saved: layout, orientation: 'auto', cards: layout.cards }));
  assert.ok(isDirty({ saved: layout, orientation: 'auto', cards: [gpu, { ...watched, process: 'chrome.exe' }, layout.cards[2]] }));
});

test('parses extended readings and resolves both metrics formats', () => {
  const values = {
    gpu: { value: null, unit: '°C', detail: 'Данные после применения' },
    'gpu.model': { value: 'Видеокарта', unit: '' },
    'process.watch:Chrome.exe': { value: 22.48, unit: '%', percent: 22.48, rows: [{ label: 'RAM', value: '49 МиБ' }] },
  };
  const update = { type: 'metrics', metrics: { ...metrics, values } };
  assert.deepEqual(parsePanelUpdate(JSON.stringify(update)), update);
  assert.equal(readingFor(gpu, update.metrics), values.gpu);
  assert.equal(readingFor(watched, update.metrics), values['process.watch:Chrome.exe']);
  assert.equal(readingFor({ ...watched, process: 'chrome.exe' }, update.metrics), undefined);
  assert.equal(readingFor({ ...gpu, metric: 'constructor' }, update.metrics), undefined);
  assert.deepEqual(readingFor(cpu, metrics), { value: 28.5, unit: '%', percent: 28.5 });
  assert.deepEqual(readingFor(ram, metrics), { value: 50, unit: '%', percent: 50, detail: '1 из 2 ГиБ' });
  assert.equal(formatMetricNumber(22.48), '22,5');
  assert.equal(parsePanelUpdate(JSON.stringify({ ...update, metrics: { ...metrics, values: { gpu: { ...values.gpu, rows: [{ label: 'RAM', value: 49 }] } } } })), null);
});

test('orientation can be published independently of cards and reset to auto', () => {
  const initial = receiveLayout(null, saved);
  assert.equal(initial.orientation, 'auto');
  assert.ok(!isDirty(initial));
  assert.ok(!isLayout({ ...saved, orientation: 'diagonal' }));
  for (const orientation of ['portrait', 'landscape', 'reversePortrait', 'reverseLandscape']) {
    const sent = { ...saved, orientation };
    assert.ok(isLayout(sent));
    const draft = { ...initial, orientation };
    assert.ok(isDirty(draft));
    const latest = receiveLayout(draft, { version: 5, cards: [ram] });
    assert.equal(latest.orientation, orientation);
    assert.deepEqual(latest.cards, [ram]);
    const published = confirmPublication(draft, sent);
    assert.ok(!isDirty(published));
    const reset = { ...published, orientation: 'auto' };
    assert.ok(isDirty(reset));
    assert.ok(!isDirty(confirmPublication(reset, { ...published.saved, orientation: 'auto' })));
  }
});

test('keeps edits when polling observes an updated version', () => {
  const draft = { saved, orientation: 'auto', cards: [{ ...cpu, label: 'Загрузка CPU' }, ram] };
  const latest = { version: 5, cards: [ram] };
  assert.deepEqual(receiveLayout(null, saved), { saved, orientation: 'auto', cards: saved.cards });
  assert.deepEqual(receiveLayout({ saved, orientation: 'auto', cards: saved.cards }, latest), { saved: latest, orientation: 'auto', cards: latest.cards });
  assert.deepEqual(receiveLayout(draft, latest), { saved: latest, orientation: 'auto', cards: draft.cards });
  assert.strictEqual(receiveLayout(draft, { ...saved, version: 3 }), draft);
  assert.ok(isDirty(draft));
});

test('publishing retains edits made while the request was pending', () => {
  const sent = { version: 4, cards: [{ ...cpu, bar: false }, ram] };
  const draft = { saved, orientation: 'auto', cards: [sent.cards[0], { ...ram, label: 'Память' }] };
  const result = confirmPublication(draft, sent);
  assert.deepEqual(result.saved, { ...sent, version: 5 });
  assert.strictEqual(result.cards, draft.cards);
  assert.ok(isDirty(result));
  assert.ok(!isDirty(confirmPublication({ saved, orientation: 'auto', cards: sent.cards }, sent)));
});

test('moves a card without mutating the original order', () => {
  assert.deepEqual(moveCard(saved.cards, 0, 1), [ram, cpu]);
  assert.deepEqual(saved.cards, [cpu, ram]);
  assert.strictEqual(moveCard(saved.cards, -1, 1), saved.cards);
  assert.strictEqual(moveCard(saved.cards, 0, 2), saved.cards);
});

test('monitoring presets use catalog intervals and custom overrides fall back to standard', () => {
  const dynamic = { id: 'cpu', intervals: [2000, 1000, 500] };
  const onDemand = { id: 'cpu.model', intervals: [0, 0, 0] };
  const rules = { cpu: { mode: 'always', intervalMs: 3500 } };
  for (const [profile, expected] of [['eco', 2000], ['standard', 1000], ['fast', 500], ['custom', 3500]]) {
    const monitoring = { ...defaultMonitoring, profile, rules };
    assert.equal(monitoringInterval(monitoring, dynamic), expected);
    assert.equal(monitoringInterval(monitoring, onDemand), 0);
    assert.deepEqual(monitoringRule(monitoring, 'cpu'), rules.cpu);
    assert.deepEqual(monitoringRule(monitoring, 'constructor'), { mode: 'visible' });
  }
  assert.equal(monitoringInterval({ ...defaultMonitoring, profile: 'custom' }, dynamic), 1000);
});

test('validates monitoring options, window bounds and metric-specific interval steps', () => {
  const valid = { ...defaultMonitoring, profile: 'custom', minutes: 1, hidden: 'pause', disconnected: true, rules: {
    cpu: { mode: 'always', intervalMs: 500 },
    ram: { mode: 'off', intervalMs: 60000 },
    'process.watch': { mode: 'visible', intervalMs: 1000 },
  } };
  assert.ok(isLayout({ ...saved, monitoring: valid }));
  assert.ok(isLayout({ ...saved, monitoring: { ...valid, minutes: 60, hidden: 'continue' } }));
  for (const edit of [
    { profile: 'boost' }, { hidden: 'always' }, { disconnected: 1 },
    { minutes: 0 }, { minutes: 61 }, { minutes: 1.5 }, { minutes: '15' }, { rules: [] },
    { rules: { cpu: { mode: 'automatic' } } },
    { rules: { 'media.player': { mode: 'always' } } },
    { rules: { 'process.watch:Chrome.exe': { mode: 'always' } } },
  ]) assert.equal(isLayout({ ...saved, monitoring: { ...valid, ...edit } }), false, JSON.stringify(edit));
  for (const [metric, intervalMs] of [
    ['cpu', 0], ['cpu', 750], ['cpu', 60500], ['cpu', '1000'], ['cpu', null],
    ['process.watch', 500], ['processes.cpu', 500],
  ]) {
    const rules = { [metric]: { mode: 'visible', intervalMs } };
    assert.equal(isLayout({ ...saved, monitoring: { ...valid, rules } }), false, JSON.stringify(rules));
  }
});

test('accepts chart catalog metadata and gates non-default monitoring or enabled charts on protocol 4', () => {
  const catalog = [
    { ...cpu, group: 'CPU', intervals: [2000, 1000, 500], chartable: true },
    { ...ram, id: 'ram.total', group: 'RAM', intervals: [0, 0, 0], chartable: false },
  ];
  const state = { layout: saved, metrics, adb: '', paired: true, connected: true, panelProtocol: 4, pending: null, catalog };
  assert.ok(isAgentState(state));
  for (const edit of [
    { intervals: [1000, 500] }, { intervals: [1000, 500, 500, 500] }, { intervals: [2000, 1000, -500] },
    { intervals: [2000, 1000, '500'] }, { chartable: 'true' },
  ]) assert.equal(isAgentState({ ...state, catalog: [{ ...catalog[0], ...edit }] }), false, JSON.stringify(edit));

  const chartCards = [{ ...cpu, chart: true }];
  const layout = { ...saved, cards: chartCards, monitoring: { ...defaultMonitoring, hidden: 'pause' } };
  assert.deepEqual(parsePanelUpdate(JSON.stringify({ type: 'layout', layout })), { type: 'layout', layout });
  assert.equal(requiredPanelProtocol(chartCards, 'auto'), 4);
  assert.equal(requiredPanelProtocol(saved.cards, 'auto', layout.monitoring), 4);
  assert.equal(requiredPanelProtocol([{ ...cpu, chart: false }], 'auto', defaultMonitoring), 1);
  assert.equal(isLayout({ ...saved, cards: [{ ...cpu, chart: 'true' }] }), false);
  assert.equal(isLayout({ ...saved, cards: [{ ...cpu, metric: 'media.spectrum', chart: true }] }), false);
});

test('publishes a chart and monitoring together, and omits them on reset', () => {
  const initial = receiveLayout(null, saved);
  const unchanged = { ...initial, cards: [{ ...cpu, chart: false }, ram],
    monitoring: { ...defaultMonitoring, rules: { cpu: { mode: 'visible' } } } };
  assert.ok(!isDirty(unchanged));
  assert.deepEqual(layoutForPublication(unchanged), { ...saved, orientation: 'auto' });

  const draft = { ...initial, cards: [{ ...cpu, chart: true }, ram], monitoring: { ...defaultMonitoring, profile: 'fast' } };
  const sent = layoutForPublication(draft);
  assert.ok(isDirty(draft));
  assert.deepEqual(sent, { ...saved, cards: draft.cards, orientation: 'auto', monitoring: draft.monitoring });
  const published = confirmPublication(draft, sent);
  assert.ok(!isDirty(published));
  const reset = { ...published, cards: unchanged.cards, monitoring: defaultMonitoring };
  assert.ok(isDirty(reset));
  assert.deepEqual(layoutForPublication(reset), { ...saved, version: 5, orientation: 'auto' });
});

test('merges monitoring edits with newer polling settings and preserves edits during publication', () => {
  const base = { ...defaultMonitoring, profile: 'custom', rules: { cpu: { mode: 'visible', intervalMs: 2000 } } };
  const initial = receiveLayout(null, { ...saved, monitoring: base });
  const local = { ...base, minutes: 30, rules: { cpu: { mode: 'always', intervalMs: 2000 } } };
  const remote = { ...base, hidden: 'pause', rules: { cpu: { mode: 'visible', intervalMs: 5000 } } };
  const latest = { ...saved, version: 5, monitoring: remote };
  const current = receiveLayout(initial, latest);
  assert.deepEqual(current.monitoring, remote);
  assert.ok(!isDirty(current));

  const edited = receiveLayout({ ...initial, monitoring: local }, latest);
  const expected = { ...remote, minutes: 30, rules: { cpu: { mode: 'always', intervalMs: 5000 } } };
  assert.deepEqual(edited.monitoring, expected);
  assert.deepEqual(mergeMonitoring(base, local, current.monitoring), expected);
  assert.ok(isDirty(edited));

  const sent = layoutForPublication(edited);
  const later = { ...edited, monitoring: { ...edited.monitoring, minutes: 45 } };
  const published = confirmPublication(later, sent);
  assert.equal(published.saved.monitoring.minutes, 30);
  assert.equal(published.monitoring.minutes, 45);
  assert.ok(isDirty(published));
  assert.strictEqual(receiveLayout(published, latest), published);
});

test('decodes metric history with gaps, empty series and equal time coordinates', () => {
  const series = [[0, 11], [350, null], [350, 0], [802.25, -1.25], [1000, 10]];
  const values = {
    cpu: { value: 10, unit: '%', series },
    ram: { value: null, unit: '%', series: [] },
  };
  const update = { type: 'metrics', metrics: { ...metrics, values } };
  const decoded = parsePanelUpdate(JSON.stringify(update));
  assert.deepEqual(decoded, update);
  assert.deepEqual(readingFor(cpu, decoded.metrics).series, series);
  assert.deepEqual(readingFor(ram, decoded.metrics).series, []);

  for (const invalid of [null, [null], [[4]], [[4, 2, 6]], [['4', 5]], [[4, '5']], [[-1, 0]],
    [[1001, 0]], [[5, 1], [4, 1]]]) {
    const invalidMetrics = { ...metrics, values: { cpu: { ...values.cpu, series: invalid } } };
    assert.equal(parsePanelUpdate(JSON.stringify({ type: 'metrics', metrics: invalidMetrics })), null, JSON.stringify(invalid));
  }
  assert.equal(isMetrics({ ...metrics, values: { cpu: { ...values.cpu, series: [[0, Infinity]] } } }), false);
});

test('reports the layout revision and only intersecting metric cards to the agent', () => {
  const layout = { ...saved, version: 9, cards: [cpu, { ...cpu, id: 'cpu-other' }, ram, watched,
    { ...cpu, id: 'player', metric: 'media.player' }] };
  const intersecting = new Set(['watch', 'cpu-other', 'removed', 'player', 'cpu']);
  assert.deepEqual(panelVisibility(layout, true, intersecting),
    { type: 'visibility', version: 9, visible: true, cards: ['cpu', 'cpu-other', 'watch'] });
  assert.deepEqual(panelVisibility(layout, false, intersecting), { type: 'visibility', version: 9, visible: false, cards: [] });
  assert.deepEqual(panelVisibility(layout, true, new Set()), { type: 'visibility', version: 9, visible: true, cards: [] });
  assert.deepEqual(parsePanelUpdate('{"type":"foreground"}'), { type: 'foreground' });
});

test('validates each view independently and requires version 5 for positioned or separate cards', () => {
  const positioned = { ...cpu, rect: { x: 850, y: 0, w: 150, h: 1000 } };
  const landscape = [{ ...ram, id: 'ram-landscape' }];
  const layout = { ...saved, cards: [positioned], landscape };
  assert.ok(isLayout(layout));
  assert.deepEqual(parsePanelUpdate(JSON.stringify({ type: 'layout', layout })), { type: 'layout', layout });
  assert.equal(requiredPanelProtocol([positioned], 'auto'), 5);
  assert.equal(requiredPanelProtocol(saved.cards, 'auto', undefined, landscape), 5);
  assert.equal(requiredPanelProtocol(saved.cards, 'auto'), 1);
  for (const rect of [
    null, [], { w: 200, h: 200 }, { ...positioned.rect, w: 149 }, { ...positioned.rect, h: 149 },
    { ...positioned.rect, y: -1 }, { ...positioned.rect, y: 1 }, { ...positioned.rect, x: 851 },
    { ...positioned.rect, w: 150.5 }, { ...positioned.rect, x: '850' }, { ...positioned.rect, z: 0 },
  ]) assert.ok(!isLayout({ ...layout, cards: [{ ...positioned, rect }] }), JSON.stringify(rect));
  assert.ok(!isLayout({ ...layout, cards: [positioned, ram] }));
  assert.ok(!isLayout({ ...layout, landscape: [positioned] }));
  assert.ok(!isLayout({ ...layout, landscape: [] }));
  assert.ok(!isLayout({ ...layout, landscape: null }));
  const many = Array.from({ length: 12 }, (_, i) => ({ ...ram, id: `wide-${i}` }));
  assert.ok(isLayout({ ...layout, landscape: many }));
  assert.ok(!isLayout({ ...layout, landscape: [...many, ...landscape] }));
});

test('chooses a default view from physical rotation and reports visible cards only in the active view', () => {
  for (const orientation of ['auto', 'portrait', 'reversePortrait', undefined]) assert.equal(initialView(orientation), 'portrait');
  for (const orientation of ['landscape', 'reverseLandscape']) assert.equal(initialView(orientation), 'landscape');
  assert.strictEqual(cardsForView(saved, 'landscape'), saved.cards);
  const wide = { ...ram, id: 'wide-only' };
  const layout = { ...saved, orientation: 'landscape', landscape: [wide] };
  assert.strictEqual(cardsForView(layout, 'portrait'), saved.cards);
  assert.strictEqual(cardsForView(layout, 'landscape'), layout.landscape);
  assert.deepEqual(panelVisibility(layout, true, new Set([wide.id, cpu.id]), 'landscape'),
    { type: 'visibility', version: layout.version, visible: true, cards: [wide.id] });
});

test('the first card mutation freezes the other view with new ids and leaves physical rotation independent', () => {
  const positioned = { ...cpu, rect: { x: 0, y: 0, w: 300, h: 650 } };
  const initial = receiveLayout(null, { ...saved, cards: [positioned], orientation: 'reverseLandscape' });
  for (const [view, other] of [['portrait', 'landscape'], ['landscape', 'portrait']]) {
    assert.strictEqual(editCards(initial, view, cards => cards.map(card => ({ ...card }))), initial);
    const changed = editCards(initial, view, cards => cards.map(card => ({ ...card, rect: { ...card.rect, x: 50 } })));
    const [local] = cardsForView(changed, view);
    const [frozen] = cardsForView(changed, other);
    assert.equal(local.id, cpu.id);
    assert.equal(local.rect.x, 50);
    assert.notEqual(frozen.id, local.id);
    assert.notStrictEqual(frozen.rect, positioned.rect);
    assert.deepEqual(frozen.rect, positioned.rect);
    assert.equal(changed.orientation, 'reverseLandscape');
    const reversed = editCards(changed, other, cards => cards.map(card => ({ ...card, label: 'Другое название' })));
    assert.strictEqual(cardsForView(reversed, view), cardsForView(changed, view));
    assert.equal(cardsForView(reversed, other)[0].id, frozen.id);
    assert.ok(isDirty(reversed));
    assert.ok(isLayout(layoutForPublication(reversed)));
  }
  const collision = { ...ram, id: 'cpu-copy-1' };
  const unique = layoutForPublication(editCards(receiveLayout(null, { ...saved, cards: [cpu, collision] }),
    'portrait', cards => [cards[1]]));
  assert.ok(isLayout(unique));
  assert.equal(new Set([...unique.cards, ...unique.landscape].map(card => card.id)).size, 3);
});

test('polling merges changes in the other view and confirmation retains both variants', () => {
  const base = { ...saved, landscape: [{ ...ram, id: 'wide' }] };
  const initial = receiveLayout(null, base);
  const edited = editCards(initial, 'landscape', cards => [{ ...cards[0], chart: true }]);
  const latest = { ...base, version: 5, cards: [{ ...cpu, label: 'Новый процессор' }] };
  const merged = receiveLayout(edited, latest);
  assert.strictEqual(merged.cards, latest.cards);
  assert.strictEqual(merged.landscape, edited.landscape);
  const sent = layoutForPublication(merged);
  const later = editCards(merged, 'portrait', cards => [{ ...cards[0], bar: false }]);
  const confirmed = confirmPublication(later, sent);
  assert.deepEqual(confirmed.saved, { ...sent, version: 6 });
  assert.strictEqual(confirmed.cards, later.cards);
  assert.strictEqual(confirmed.landscape, edited.landscape);
  assert.ok(isDirty(confirmed));
  const collision = receiveLayout(edited, { ...latest, cards: [{ ...cpu, id: 'wide' }], landscape: undefined });
  assert.notEqual(collision.cards[0].id, collision.landscape[0].id);
  assert.ok(isLayout(layoutForPublication(collision)));
});

test('history groups text edits, preserves newer untouched fields, and supports undo during publication', () => {
  const initial = { draft: receiveLayout(null, saved), past: [], future: [], view: 'portrait' };
  const rename = label => draft => editCards(draft, 'landscape', cards => [{ ...cards[0], label }, cards[1]]);
  const grouped = recordEdit(recordEdit(initial, rename('Новое'), 'landscape', 1), rename('Новое название'), 'landscape', 1);
  assert.equal(grouped.past.length, 1);
  const sent = layoutForPublication(grouped.draft);
  const latest = { ...grouped, draft: receiveLayout(grouped.draft, { ...saved, version: 6, orientation: 'portrait' }) };
  const undone = travelHistory(latest, 'undo');
  assert.equal(undone.view, 'landscape');
  assert.deepEqual(undone.draft.cards, saved.cards);
  assert.equal(undone.draft.landscape, undefined);
  assert.equal(undone.draft.orientation, 'portrait');
  const redone = travelHistory(undone, 'redo');
  assert.equal(redone.draft.landscape[0].label, 'Новое название');
  assert.equal(redone.draft.orientation, 'portrait');
  const fork = recordEdit(undone, rename('Вместо этого'), 'landscape');
  assert.equal(fork.future.length, 0);

  const pendingUndo = travelHistory(grouped, 'undo');
  const confirmed = confirmPublication(pendingUndo.draft, sent);
  assert.strictEqual(receiveLayout(confirmed, { ...sent, version: sent.version + 1 }), confirmed);
  assert.ok(isDirty(confirmed));
  assert.equal(confirmed.landscape, undefined);
});

test('limits history to the latest 100 distinct operations', () => {
  const start = { draft: receiveLayout(null, saved), past: [], future: [] };
  let history = start;
  for (let value = 1; value <= 105; value++) {
    history = recordEdit(history, draft => ({ ...draft, monitoring: { ...defaultMonitoring, minutes: value % 60 + 1 } }));
  }
  assert.equal(history.past.length, 100);
  for (let index = 0; index < 100; index++) history = travelHistory(history, 'undo');
  assert.equal(history.draft.monitoring.minutes, 6);
  assert.equal(history.future.length, 100);
  assert.strictEqual(travelHistory(history, 'undo'), history);
  for (let index = 0; index < 100; index++) history = travelHistory(history, 'redo');
  assert.equal(history.draft.monitoring.minutes, 46);
});
