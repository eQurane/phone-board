import assert from 'node:assert/strict';
import test from 'node:test';
import { panelPageSelection } from '../src/panel-page-selection.ts';

const page = (id, name = id) => ({ id, name, cards: [] });
const publication = {
  dashboards: {
    portrait: { pages: [page('p-overview'), page('p-mixer')] },
    landscape: { pages: [page('l-overview'), page('l-processes')] },
  },
};

const storage = () => {
  const data = new Map();
  return { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) };
};

test('without the origin-scoped bridge both dashboards stay on the first page and rotation stays off', async () => {
  const { firstPageOnly } = await import('../src/panel-page-selection.ts');
  const live = structuredClone(publication);
  live.dashboards.portrait.rotation = { enabled: true };
  const fallback = firstPageOnly(live);
  assert.deepEqual(fallback.dashboards.portrait.pages.map(p => p.id), ['p-overview']);
  assert.deepEqual(fallback.dashboards.landscape.pages.map(p => p.id), ['l-overview']);
  assert.ok(!fallback.dashboards.portrait.rotation?.enabled);
  assert.equal(live.dashboards.portrait.pages.length, 2);
});

test('upgrading Phone Box 0.6 preserves both current pages and respects subsequent Phone Board choices', () => {
  const local = storage();
  local.setItem('phonebox.current-page.portrait', 'p-mixer');
  local.setItem('phonebox.current-page.landscape', 'l-processes');
  const upgraded = panelPageSelection(() => local);
  upgraded.reconcile(publication);
  assert.deepEqual(upgraded.pageIds, { portrait: 'p-mixer', landscape: 'l-processes' });

  upgraded.remember('portrait', 'p-overview');
  const restarted = panelPageSelection(() => local);
  restarted.reconcile(publication);
  assert.deepEqual(restarted.pageIds, { portrait: 'p-overview', landscape: 'l-processes' });
});

test('restores the last opened page of each orientation when the panel restarts', () => {
  const local = storage();
  const first = panelPageSelection(() => local);
  first.reconcile(publication);
  first.remember('portrait', 'p-mixer');
  first.remember('landscape', 'l-processes');

  const restarted = panelPageSelection(() => local);
  restarted.reconcile(publication);
  assert.deepEqual(restarted.pageIds, { portrait: 'p-mixer', landscape: 'l-processes' });
});

test('keeps renamed and reordered pages, and remembers the fallback when a publication removes a selection', () => {
  const local = storage();
  const panel = panelPageSelection(() => local);
  panel.reconcile(publication);
  panel.remember('portrait', 'p-mixer');
  panel.remember('landscape', 'l-processes');

  const renamed = {
    dashboards: {
      portrait: { pages: [page('p-sound'), page('p-overview'), page('p-mixer', 'Звук')] },
      landscape: publication.dashboards.landscape,
    },
  };
  panel.reconcile(renamed);
  assert.deepEqual(panel.pageIds, { portrait: 'p-mixer', landscape: 'l-processes' });

  const removed = {
    dashboards: {
      portrait: { pages: [page('p-sound'), page('p-overview')] },
      landscape: publication.dashboards.landscape,
    },
  };
  panel.reconcile(removed);
  assert.deepEqual(panel.pageIds, { portrait: 'p-sound', landscape: 'l-processes' });

  const restarted = panelPageSelection(() => local);
  restarted.reconcile(renamed);
  assert.deepEqual(restarted.pageIds, { portrait: 'p-sound', landscape: 'l-processes' });
});

test('continues to navigate when WebView storage is unavailable', () => {
  const panel = panelPageSelection(() => { throw new DOMException('Access denied', 'SecurityError'); });
  panel.reconcile(publication);
  panel.remember('portrait', 'p-mixer');
  panel.reconcile(publication);
  assert.deepEqual(panel.pageIds, { portrait: 'p-mixer', landscape: 'l-overview' });
});
