import assert from 'node:assert/strict';
import test from 'node:test';
import {
  editDashboardRotation, editPageRotation, isDirty, isLayout, layoutForPublication,
  receiveLayout, recordEdit, travelHistory,
} from '../src/model.ts';
import { addPage } from '../src/page-operations.ts';

const layout = {
  version: 1,
  dashboards: {
    portrait: { pages: [{ id: 'portrait', name: 'Обзор', cards: [] }] },
    landscape: { pages: [{ id: 'landscape', name: 'Обзор', cards: [] }] },
  },
};

test('publishes rotation independently by orientation and undoes the selected page edit', () => {
  const initial = { draft: receiveLayout(null, layout), past: [], future: [] };
  const enabled = recordEdit(initial, draft => editDashboardRotation(draft, 'portrait', { enabled: true }), 'portrait');
  const edited = recordEdit(enabled, draft => editPageRotation(draft, 'portrait', 'portrait',
    { included: false, durationSeconds: 3600 }), 'portrait');
  const published = layoutForPublication(edited.draft);

  assert.ok(isDirty(edited.draft));
  assert.ok(isLayout(JSON.parse(JSON.stringify(published))));
  assert.deepEqual(published.dashboards.portrait, {
    rotation: { enabled: true },
    pages: [{ id: 'portrait', name: 'Обзор', cards: [], rotation: { included: false, durationSeconds: 3600 } }],
  });
  assert.deepEqual(published.dashboards.landscape, layout.dashboards.landscape);
  assert.deepEqual(travelHistory(edited, 'undo').draft.dashboards, enabled.draft.dashboards);
  assert.strictEqual(edited.draft.saved, layout);
});

test('new pages inherit the default cycle settings and an older layout remains valid', () => {
  assert.ok(isLayout(layout));
  const draft = addPage(receiveLayout(null, layout), 'portrait', 'network');
  const edited = editPageRotation(draft, 'portrait', 'network', { included: true, durationSeconds: 15 });
  assert.strictEqual(edited, draft);
});

test('keeps an orientation-specific interaction pause when rotation is disabled and re-enabled', () => {
  const draft = receiveLayout(null, layout);
  const configured = editDashboardRotation(draft, 'portrait', { interactionPauseSeconds: 0 });
  assert.deepEqual(layoutForPublication(configured).dashboards.portrait.rotation,
    { enabled: false, interactionPauseSeconds: 0 });
  const enabled = editDashboardRotation(configured, 'portrait', { enabled: true });
  const disabled = editDashboardRotation(enabled, 'portrait', { enabled: false });
  assert.deepEqual(layoutForPublication(disabled).dashboards.portrait.rotation,
    { enabled: false, interactionPauseSeconds: 0 });
  const restored = editDashboardRotation(disabled, 'portrait', { interactionPauseSeconds: 60 });
  assert.equal(layoutForPublication(restored).dashboards.portrait.rotation, undefined);
  assert.deepEqual(layoutForPublication(configured).dashboards.landscape, layout.dashboards.landscape);
  for (const interactionPauseSeconds of [0, 3600, -1, 3601, 1.5, '60', null]) {
    const updated = structuredClone(layout);
    updated.dashboards.portrait.rotation = { enabled: true, interactionPauseSeconds };
    assert.equal(isLayout(updated), interactionPauseSeconds === 0 || interactionPauseSeconds === 3600);
  }
});

test('rejects malformed rotation options and display times outside the supported range', () => {
  for (const durationSeconds of [0, 3601, -1, '15', null, 1.5]) {
    const invalid = structuredClone(layout);
    invalid.dashboards.portrait.pages[0].rotation = { included: true, durationSeconds };
    assert.equal(isLayout(invalid), false);
  }
  for (const rotation of [null, {}, { enabled: 'true' }, { enabled: true, unknown: true }]) {
    const invalid = structuredClone(layout);
    invalid.dashboards.portrait.rotation = rotation;
    assert.equal(isLayout(invalid), false);
  }
});
