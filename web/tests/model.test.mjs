import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cardsForView, confirmPublication, defaultMonitoring, editCards, formatMediaTime, formatMetricNumber, initialView,
  isAgentState, isDirty, isLayout,
  isMetrics, layoutForPublication, mergeMonitoring, monitoringInterval, monitoringRule, moveCard, panelVisibility,
  parsePanelUpdate, readingFor, receiveLayout, recordEdit, travelHistory,
} from '../src/model.ts';

const cpu = { id: 'cpu', label: 'Процессор', metric: 'cpu', color: '#70e3ba', bar: true };
const ram = { id: 'ram', label: 'Оперативная память', metric: 'ram', color: '#a9a3fa', bar: true };
function layoutWithCards(cards, layout = { version: 4 }, landscape = []) {
  const page = (id, cards) => ({ id, name: 'Обзор', cards });
  return { ...layout, dashboards: {
    portrait: { pages: [page('portrait', cards)] },
    landscape: { pages: [page('landscape', landscape)] },
  } };
}
const saved = layoutWithCards([cpu, ram]);
const portrait = layout => cardsForView(layout, 'portrait');
const landscape = layout => cardsForView(layout, 'landscape');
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
  assert.ok(isLayout(layoutWithCards([])));
  assert.ok(!isLayout({ ...saved, dashboards: { ...saved.dashboards, portrait: { pages: [] } } }));
  assert.ok(!isLayout(layoutWithCards([cpu, cpu])));
  assert.ok(!isLayout(layoutWithCards([{ ...cpu, label: '  ' }])));
  assert.ok(!isLayout(layoutWithCards([{ ...cpu, label: 'a'.repeat(33) }])));
  assert.ok(!isLayout(layoutWithCards([{ ...cpu, id: 'x'.repeat(48) }])));
  assert.ok(!isLayout(layoutWithCards([{ ...cpu, color: '#aba' }])));
  assert.ok(!isLayout(layoutWithCards(Array.from({ length: 13 }, (_, i) => ({ ...cpu, id: `cpu-${i}` })))));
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

test('reads the published page command with a version, orientation and page ID', () => {
  const command = { type: 'openPage', version: 4, orientation: 'landscape', pageId: 'details' };
  assert.deepEqual(parsePanelUpdate(JSON.stringify(command)), command);
  for (const invalid of [{ version: '4' }, { version: 0 }, { orientation: 'auto' }, { pageId: 'a b' }]) {
    assert.equal(parsePanelUpdate(JSON.stringify({ ...command, ...invalid })), null);
  }
});

test('accepts live media, unavailable sources and acknowledgements', () => {
  const unavailable = { player: null, mixer: null };
  const state = { layout: saved, metrics, adb: '', paired: true, connected: true, panelProtocol: 3, pending: null };
  for (const current of [media, unavailable, null, undefined]) assert.ok(isAgentState({ ...state, media: current }));

  const bins = Array.from({ length: 32 }, (_, index) => Math.round(index * 255 / 31));
  for (const update of [
    { type: 'media', media }, { type: 'media', media: unavailable },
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
    { type: 'spectrum', bins }, { type: 'spectrum', bins: [] }, { type: 'ack', id: 0, ok: true },
    { type: 'ack', id: '1', ok: true }, { type: 'ack', id: 3, ok: 1 },
  ]) assert.equal(parsePanelUpdate(JSON.stringify(invalid)), null);
});

test('accepts player and mixer but rejects retired media and Discord cards', () => {
  for (const metric of ['media.spectrum', 'discord.mute', 'discord.channel']) {
    assert.equal(isLayout(layoutWithCards([{ ...cpu, metric, bar: false }])), false);
  }
  for (const metric of ['media.player', 'media.mixer']) {
    assert.ok(isLayout(layoutWithCards([{ ...cpu, metric, bar: false }])));
  }
});

test('formats media time with optional hours and ignores partial seconds', () => {
  assert.equal(formatMediaTime(0), '0:00');
  assert.equal(formatMediaTime(785_900), '13:05');
  assert.equal(formatMediaTime(3_665_010), '1:01:05');
});

test('accepts catalog metrics and preserves exact watched process names', () => {
  const layout = layoutWithCards([gpu, watched, { ...watched, id: 'watch2', process: 'notepad.exe' }], { version: 5 });
  const catalog = [{ id: gpu.metric, label: gpu.label, group: 'GPU', color: gpu.color, bar: gpu.bar }];
  const state = { layout, catalog, metrics, adb: '', paired: true, connected: true, panelProtocol: 1, pending: null };
  assert.ok(isAgentState(state));
  assert.ok(isAgentState({ ...state, connected: false, panelProtocol: null }));
  assert.ok(!isAgentState({ ...state, catalog: [...catalog, ...catalog] }));
  assert.deepEqual(parsePanelUpdate(JSON.stringify({ type: 'layout', layout })), { type: 'layout', layout });

  for (const process of [undefined, '', ' Chrome.exe', 'Chrome.exe ', 'c:\\Chrome.exe', 'a\nb', '?.exe', '😀'.repeat(81)]) {
    assert.ok(!isLayout(layoutWithCards([{ ...watched, process }])));
  }
  assert.ok(isLayout(layoutWithCards([{ ...watched, process: '😀'.repeat(80) }])));
  assert.ok(!isLayout(layoutWithCards([{ ...gpu, process: watched.process }])));
  assert.ok(!isLayout(layoutWithCards([{ ...gpu, metric: 'GPU' }])));
  assert.ok(isLayout(layoutWithCards([{ ...gpu, metric: 'custom.metric_1' }])));
  assert.ok(!isDirty(receiveLayout(null, layout)));
  assert.ok(isDirty(editCards(receiveLayout(null, layout), 'portrait', cards => [gpu, { ...watched, process: 'chrome.exe' }, cards[2]])));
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
    const latest = receiveLayout(draft, layoutWithCards([ram], { version: 5 }));
    assert.equal(latest.orientation, orientation);
    assert.deepEqual(portrait(latest), [ram]);
    const published = confirmPublication(draft, sent);
    assert.ok(!isDirty(published));
    const reset = { ...published, orientation: 'auto' };
    assert.ok(isDirty(reset));
    assert.ok(!isDirty(confirmPublication(reset, { ...published.saved, orientation: 'auto' })));
  }
});

test('keeps edits when polling observes an updated version', () => {
  const initial = receiveLayout(null, saved);
  const draft = editCards(initial, 'portrait', () => [{ ...cpu, label: 'Загрузка CPU' }, ram]);
  const latest = layoutWithCards([ram], { version: 5 });
  assert.deepEqual(receiveLayout(initial, latest), { saved: latest, orientation: 'auto', dashboards: latest.dashboards });
  const edited = receiveLayout(draft, latest);
  assert.strictEqual(edited, draft, 'a remote deletion conflicts with an edit on that page');
  assert.strictEqual(receiveLayout(draft, { ...saved, version: 3 }), draft);
  assert.ok(isDirty(draft));
});

test('publishing retains edits made while the request was pending', () => {
  const initial = receiveLayout(null, saved);
  const publishing = editCards(initial, 'portrait', () => [{ ...cpu, bar: false }, ram]);
  const sent = layoutForPublication(publishing);
  const draft = editCards(publishing, 'portrait', cards => [cards[0], { ...ram, label: 'Память' }]);
  const result = confirmPublication(draft, sent);
  assert.deepEqual(result.saved, { ...sent, version: 5 });
  assert.strictEqual(portrait(result), portrait(draft));
  assert.ok(isDirty(result));
  assert.ok(!isDirty(confirmPublication(publishing, sent)));
});

test('moves a card without mutating the original order', () => {
  assert.deepEqual(moveCard(portrait(saved), 0, 1), [ram, cpu]);
  assert.deepEqual(portrait(saved), [cpu, ram]);
  assert.strictEqual(moveCard(portrait(saved), -1, 1), portrait(saved));
  assert.strictEqual(moveCard(portrait(saved), 0, 2), portrait(saved));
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

test('accepts chart catalog metadata and chart cards', () => {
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
  const layout = layoutWithCards(chartCards, { ...saved, monitoring: { ...defaultMonitoring, hidden: 'pause' } });
  assert.deepEqual(parsePanelUpdate(JSON.stringify({ type: 'layout', layout })), { type: 'layout', layout });
  assert.equal(isLayout(layoutWithCards([{ ...cpu, chart: 'true' }])), false);
  assert.equal(isLayout(layoutWithCards([{ ...cpu, metric: 'media.spectrum', chart: true }])), false);
});

test('publishes a chart and monitoring together, and omits them on reset', () => {
  const initial = receiveLayout(null, saved);
  const unchanged = { ...initial,
    monitoring: { ...defaultMonitoring, rules: { cpu: { mode: 'visible' } } } };
  assert.ok(!isDirty(unchanged));
  assert.deepEqual(layoutForPublication(unchanged), { ...saved, orientation: 'auto' });

  const draft = { ...editCards(initial, 'portrait', () => [{ ...cpu, chart: true }, ram]), monitoring: { ...defaultMonitoring, profile: 'fast' } };
  const sent = layoutForPublication(draft);
  assert.ok(isDirty(draft));
  assert.deepEqual(sent, layoutWithCards(portrait(draft), { version: 4, orientation: 'auto', monitoring: draft.monitoring }));
  const published = confirmPublication(draft, sent);
  assert.ok(!isDirty(published));
  const reset = { ...editCards(published, 'portrait', () => portrait(unchanged)), monitoring: defaultMonitoring };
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
  const layout = layoutWithCards([cpu, { ...cpu, id: 'cpu-other' }, ram, watched,
    { ...cpu, id: 'player', metric: 'media.player' }], { version: 9 });
  const intersecting = new Set(['watch', 'cpu-other', 'removed', 'player', 'cpu']);
  assert.deepEqual(panelVisibility(layout, true, intersecting),
    { type: 'visibility', version: 9, visible: true, cards: ['cpu', 'cpu-other', 'watch','player'] });
  assert.deepEqual(panelVisibility(layout, false, intersecting), { type: 'visibility', version: 9, visible: false, cards: [] });
  assert.deepEqual(panelVisibility(layout, true, new Set()), { type: 'visibility', version: 9, visible: true, cards: [] });
  assert.deepEqual(parsePanelUpdate('{"type":"foreground"}'), { type: 'foreground' });
});

test('validates positioned and automatic cards on different pages', () => {
  const positioned = { ...cpu, rect: { x: 850, y: 0, w: 150, h: 1000 } };
  const landscape = [{ ...ram, id: 'ram-landscape' }];
  const layout = layoutWithCards([positioned], saved, landscape);
  assert.ok(isLayout(layout));
  assert.deepEqual(parsePanelUpdate(JSON.stringify({ type: 'layout', layout })), { type: 'layout', layout });
  for (const rect of [
    null, [], { w: 200, h: 200 }, { ...positioned.rect, w: 149 }, { ...positioned.rect, h: 149 },
    { ...positioned.rect, y: -1 }, { ...positioned.rect, y: 1 }, { ...positioned.rect, x: 851 },
    { ...positioned.rect, w: 150.5 }, { ...positioned.rect, x: '850' }, { ...positioned.rect, z: 0 },
  ]) assert.ok(!isLayout(layoutWithCards([{ ...positioned, rect }], saved, landscape)), JSON.stringify(rect));
  assert.ok(!isLayout(layoutWithCards([positioned, ram], saved, landscape)));
  assert.ok(!isLayout(layoutWithCards([positioned], saved, [positioned])));
  assert.ok(isLayout(layoutWithCards([positioned])));
  assert.ok(!isLayout(layoutWithCards([positioned], saved, null)));
  const many = Array.from({ length: 12 }, (_, i) => ({ ...ram, id: `wide-${i}` }));
  assert.ok(isLayout(layoutWithCards([positioned], saved, many)));
  assert.ok(!isLayout(layoutWithCards([positioned], saved, [...many, ...landscape])));
});

test('chooses a default view from physical rotation and reports visible cards only in the active view', () => {
  for (const orientation of ['auto', 'portrait', 'reversePortrait', undefined]) assert.equal(initialView(orientation), 'portrait');
  for (const orientation of ['landscape', 'reverseLandscape']) assert.equal(initialView(orientation), 'landscape');
  assert.deepEqual(landscape(saved), []);
  const wide = { ...ram, id: 'wide-only' };
  const layout = layoutWithCards(portrait(saved), { version: 4, orientation: 'landscape' }, [wide]);
  assert.strictEqual(cardsForView(layout, 'portrait'), portrait(saved));
  assert.deepEqual(landscape(layout), [wide]);
  assert.deepEqual(panelVisibility(layout, true, new Set([wide.id, cpu.id]), 'landscape'),
    { type: 'visibility', version: layout.version, visible: true, cards: [wide.id] });
});

test('editing cards in one orientation leaves the other dashboard unchanged', () => {
  const positioned = { ...cpu, rect: { x: 0, y: 0, w: 300, h: 650 } };
  const base = layoutWithCards([positioned], { ...saved, orientation: 'reverseLandscape' }, [ram]);
  const initial = receiveLayout(null, base);
  assert.strictEqual(editCards(initial, 'portrait', cards => cards.map(card => ({ ...card }))), initial);
  const changed = editCards(initial, 'portrait', cards => cards.map(card => ({ ...card, rect: { ...card.rect, x: 50 } })));
  assert.equal(portrait(changed)[0].id, cpu.id);
  assert.equal(portrait(changed)[0].rect.x, 50);
  assert.strictEqual(landscape(changed), landscape(initial));
  assert.equal(changed.orientation, 'reverseLandscape');
  assert.ok(isDirty(changed));
  assert.ok(isLayout(layoutForPublication(changed)));
});

test('polling merges changes in the other orientation and confirmation retains both variants', () => {
  const wide = { ...ram, id: 'wide' };
  const base = layoutWithCards(portrait(saved), saved, [wide]);
  const initial = receiveLayout(null, base);
  const edited = editCards(initial, 'landscape', cards => [{ ...cards[0], chart: true }]);
  const latest = layoutWithCards([{ ...cpu, label: 'Новый процессор' }], { ...base, version: 5 }, [wide]);
  const merged = receiveLayout(edited, latest);
  assert.strictEqual(portrait(merged), portrait(latest));
  assert.strictEqual(landscape(merged)[0], landscape(edited)[0]);
  const sent = layoutForPublication(merged);
  const later = editCards(merged, 'portrait', cards => [{ ...cards[0], bar: false }]);
  const confirmed = confirmPublication(later, sent);
  assert.deepEqual(confirmed.saved, { ...sent, version: 6 });
  assert.strictEqual(portrait(confirmed), portrait(later));
  assert.strictEqual(landscape(confirmed)[0], landscape(edited)[0]);
  assert.ok(isDirty(confirmed));
});

test('history groups text edits, preserves newer untouched fields, and supports undo during publication', () => {
  const base = layoutWithCards(portrait(saved), saved, [{ ...cpu, id: 'wide' }, { ...ram, id: 'wide-ram' }]);
  const initial = { draft: receiveLayout(null, base), past: [], future: [], view: 'portrait' };
  const rename = label => draft => editCards(draft, 'landscape', cards => [{ ...cards[0], label }, cards[1]]);
  const grouped = recordEdit(recordEdit(initial, rename('Новое'), 'landscape', 1), rename('Новое название'), 'landscape', 1);
  assert.equal(grouped.past.length, 1);
  const sent = layoutForPublication(grouped.draft);
  const latest = { ...grouped, draft: receiveLayout(grouped.draft, { ...base, version: 6, orientation: 'portrait' }) };
  const undone = travelHistory(latest, 'undo');
  assert.equal(undone.view, 'landscape');
  assert.deepEqual(portrait(undone.draft), portrait(saved));
  assert.deepEqual(landscape(undone.draft), landscape(base));
  assert.equal(undone.draft.orientation, 'portrait');
  const redone = travelHistory(undone, 'redo');
  assert.equal(landscape(redone.draft)[0].label, 'Новое название');
  assert.equal(redone.draft.orientation, 'portrait');
  const fork = recordEdit(undone, rename('Вместо этого'), 'landscape');
  assert.equal(fork.future.length, 0);

  const pendingUndo = travelHistory(grouped, 'undo');
  const confirmed = confirmPublication(pendingUndo.draft, sent);
  assert.strictEqual(receiveLayout(confirmed, { ...sent, version: sent.version + 1 }), confirmed);
  assert.ok(isDirty(confirmed));
  assert.deepEqual(landscape(confirmed), landscape(base));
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
