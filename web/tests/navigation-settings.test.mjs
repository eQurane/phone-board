import assert from 'node:assert/strict';
import test from 'node:test';
import {
  editDashboardNavigation, isDirty, isLayout, layoutForPublication,
  receiveLayout, recordEdit, travelHistory,
} from '../src/model.ts';

const publication = {
  version: 1,
  dashboards: {
    portrait: { pages: [{ id: 'p', name: 'Обзор', cards: [] }] },
    landscape: { pages: [{ id: 'l', name: 'Обзор', cards: [] }] },
  },
};

test('a separate navigation row is reserved only for a permanently visible multi-page strip', async () => {
  const { reservedNavigation, defaultDashboardNavigation } = await import('../src/navigation-settings.ts');
  assert.equal(reservedNavigation(1), undefined);
  assert.equal(reservedNavigation(2), 'bottom');
  assert.equal(reservedNavigation(2, { ...defaultDashboardNavigation, position: 'top' }), 'top');
  for (const settings of [{ placement: 'overlay' }, { visibility: 'autoHide' }, { visibility: 'hidden' }]) {
    assert.equal(reservedNavigation(2, { ...defaultDashboardNavigation, ...settings }), undefined);
  }
});

test('publishes navigation independently by orientation and undoes draft changes', () => {
  const navigation = { indicator: 'names', position: 'top', visibility: 'autoHide',
    placement: 'separate', showArrows: true, showCountdown: true };
  const initial = { draft: receiveLayout(null, publication), past: [], future: [] };
  const edited = recordEdit(initial, draft => editDashboardNavigation(draft, 'landscape', navigation), 'landscape');
  const sent = JSON.parse(JSON.stringify(layoutForPublication(edited.draft)));

  assert.ok(isDirty(edited.draft));
  assert.ok(isLayout(sent));
  assert.deepEqual(sent.dashboards.landscape.navigation, navigation);
  assert.deepEqual(sent.dashboards.portrait, publication.dashboards.portrait);
  assert.deepEqual(edited.draft.saved, publication);
  assert.deepEqual(travelHistory(edited, 'undo').draft.dashboards, publication.dashboards);
});

test('accepts publications without navigation and omits settings restored to their defaults', () => {
  assert.ok(isLayout(publication));
  const draft = receiveLayout(null, publication);
  const edited = editDashboardNavigation(draft, 'portrait', { position: 'top' });
  const restored = editDashboardNavigation(edited, 'portrait', { position: 'bottom' });
  assert.equal(isDirty(restored), false);
  assert.deepEqual(layoutForPublication(restored).dashboards, publication.dashboards);
});

test('rejects unsupported navigation options for either orientation', () => {
  const valid = { indicator: 'numbers', position: 'bottom', visibility: 'always',
    placement: 'overlay', showArrows: false, showCountdown: true };
  for (const navigation of [null, {}, { ...valid, indicator: 'labels' }, { ...valid, position: 'left' },
    { ...valid, visibility: 'sometimes' }, { ...valid, placement: 'float' }, { ...valid, showArrows: 1 },
    { ...valid, showCountdown: 'true' }, { ...valid, unknown: false }]) {
    for (const view of ['portrait', 'landscape']) {
      const invalid = structuredClone(publication);
      invalid.dashboards[view].navigation = navigation;
      assert.equal(isLayout(invalid), false);
    }
  }
});


test('keeps unsaved navigation when a newer publication changes rotation and transitions', () => {
  const initial = receiveLayout(null, publication);
  const edited = editDashboardNavigation(initial, 'portrait', { showArrows: true });
  const incoming = structuredClone(publication);
  incoming.version = 2;
  incoming.dashboards.portrait.rotation = { enabled: true };
  incoming.dashboards.portrait.transition = { effect: 'slide', durationMs: 600 };

  const merged = layoutForPublication(receiveLayout(edited, incoming)).dashboards.portrait;
  assert.deepEqual(merged.rotation, { enabled: true });
  assert.deepEqual(merged.transition, { effect: 'slide', durationMs: 600 });
  assert.equal(merged.navigation.showArrows, true);
});
