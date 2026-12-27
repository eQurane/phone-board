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
