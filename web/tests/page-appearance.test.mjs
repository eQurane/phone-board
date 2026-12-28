import assert from 'node:assert/strict';
import test from 'node:test';
import {
  editDashboardWorkspace, editPageAppearance, isLayout, layoutForPublication, parsePanelUpdate, receiveLayout,
} from '../src/model.ts';
import { positionAutomaticCards } from '../src/geometry.ts';
import { copyPageToOrientation } from '../src/page-operations.ts';
import { responsiveGrid } from '../src/responsive-layout.ts';

const layout = {
  version: 1,
  dashboards: {
    portrait: { pages: [{ id: 'one', name: 'One', cards: [] }, { id: 'two', name: 'Two', cards: [] }] },
    landscape: { pages: [{ id: 'wide', name: 'Wide', cards: [] }] },
  },
};
const fullScreen = { showBrand: false, showStatus: false, showPageName: false, avoidCutout: false, padding: 0, gap: 0, cardRadius: 0 };
const spacious = { showBrand: true, showStatus: true, showPageName: true, avoidCutout: true, padding: 64, gap: 64, cardRadius: 48 };
const linear = { background: { kind: 'linear', color: '#123456', endColor: '#0088ca', angle: 360 }, cardOpacity: 0 };
const radial = { background: { kind: 'radial', color: '#111111', endColor: '#abcdef' }, cardOpacity: 100 };

test('publishes separate workspace settings and preserves the selected empty page backgrounds when reopened', () => {
  assert.ok(isLayout(layout));
  let draft = receiveLayout(null, layout);
  draft = editDashboardWorkspace(draft, 'portrait', fullScreen);
  draft = editDashboardWorkspace(draft, 'landscape', spacious);
  draft = editPageAppearance(draft, 'portrait', 'one', linear);
  draft = editPageAppearance(draft, 'portrait', 'two', radial);
  const publication = JSON.parse(JSON.stringify(layoutForPublication(draft)));
  assert.ok(isLayout(publication));
  const { portrait, landscape } = receiveLayout(null, publication).dashboards;
  assert.deepEqual(portrait.workspace, fullScreen);
  assert.deepEqual(landscape.workspace, spacious);
  assert.deepEqual(portrait.pages.map(page => page.appearance), [linear, radial]);
  assert.equal(landscape.pages[0].appearance, undefined);

  assert.equal(editDashboardWorkspace(draft, 'landscape', { gap: 65 }), draft);
  assert.equal(editDashboardWorkspace(draft, 'landscape', { cardRadius: 49 }), draft);
  assert.equal(editDashboardWorkspace(draft, 'portrait', { padding: -1 }), draft);
  assert.equal(editPageAppearance(draft, 'portrait', 'one', { cardOpacity: 101 }), draft);
  publication.dashboards.portrait.pages[0].appearance.background.angle = -1;
  assert.equal(isLayout(publication), false);
});

test('the configured automatic gaps are preserved in Responsive and when copying the source grid', () => {
  const cards = [{ id: 'a' }, { id: 'b' }];
  const size = { width: 400, height: 800 };
  const source = { id: 'source', name: 'Source', cards, canvas: { ...size, mode: 'fit' } };
  const copy = copyPageToOrientation(source, 'portrait', 'keepCanvas', [], 'copy', card => `copy-${card.id}`, 64);
  const [first, second] = copy.cards;
  assert.equal(second.rect.x - first.rect.w, 160);
  const [flushFirst, flushSecond] = positionAutomaticCards(cards, false, size.width, size.height, 0);
  assert.equal(flushSecond.rect.x, flushFirst.rect.w);
  assert.deepEqual(responsiveGrid(size, 3, 64), { columns: 1, rowHeight: 224, gap: 64, contentHeight: 800 });
  assert.deepEqual(responsiveGrid(size, 3, 0), { columns: 2, rowHeight: 400, gap: 0, contentHeight: 800 });
});

test('accepts native screen updates with safe insets in either orientation', () => {
  const message = {
    type: 'screen',
    screen: { orientation: 'portrait', width: 400, height: 800, density: 2.5,
      safeInsets: { top: 24, right: 0, bottom: 0, left: 0 } },
  };
  assert.deepEqual(parsePanelUpdate(JSON.stringify(message)), message);
  message.screen = { ...message.screen, orientation: 'landscape', width: 800, height: 400,
    safeInsets: { top: 0, right: 24, bottom: 0, left: 0 } };
  assert.deepEqual(parsePanelUpdate(JSON.stringify(message)), message);
  message.screen.safeInsets.right = -24;
  assert.equal(parsePanelUpdate(JSON.stringify(message)), null);
});
