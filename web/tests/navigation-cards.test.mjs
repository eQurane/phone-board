import assert from 'node:assert/strict';
import test from 'node:test';
import { editCards, isDirty, isLayout, layoutForPublication, panelVisibility, receiveLayout, recordEdit, travelHistory } from '../src/model.ts';
import { adaptNavigationForPageCopy, countUnavailableNavigationTargets, runNavigationButton } from '../src/navigation-cards.ts';
import { clonePage, countPageLinks, insertPage, removePage } from '../src/page-operations.ts';

const button = {
  id: 'to-network', label: 'Сеть', metric: 'navigation.button', color: '#78cffe', bar: false,
  navigation: { action: 'page', icon: 'arrowRight', size: 'medium', targetPageId: 'network' },
};
const layout = {
  version: 1,
  dashboards: {
    portrait: { pages: [
      { id: 'overview', name: 'Обзор', cards: [button] },
      { id: 'network', name: 'Сеть', cards: [] },
    ] },
    landscape: { pages: [{ id: 'wide', name: 'Обзор', cards: [] }] },
  },
};

test('widget page links follow deletion and copying without removing sibling controls', () => {
  const sample = structuredClone(layout);
  const pages = sample.dashboards.portrait.pages;
  const layer = {id:'jump',kind:'button',action:'page',targetPageId:'network',color:'#ffffff',x:0,y:0,w:80,h:30,open:['color']};
  const {navigation,...base} = button;
  pages[0].cards = [{...base,metric:'widget',overrides:{'jump:color':'#aaaaaa'},
    widget:{id:'remote',name:'Remote',width:200,height:100,layers:[layer,{...layer,id:'stop',action:'pause',targetPageId:undefined}]}}];
  assert.ok(isLayout(sample));
  assert.equal(countPageLinks(pages,'network'),1);
  const draft = receiveLayout(null,sample);
  const after = resolution => removePage(draft,'portrait','network',resolution).dashboards.portrait.pages[0].cards[0];
  const removed = after({type:'delete'});
  assert.deepEqual(removed.widget.layers.map(l=>l.id),['stop']);
  assert.ok(!removed.overrides?.['jump:color']);
  assert.equal(after({type:'redirect',targetPageId:'overview'}).widget.layers[0].targetPageId,'overview');
  assert.equal(adaptNavigationForPageCopy(pages[0],[]).cards[0].widget.layers[0].action,'next');
  assert.equal(layer.targetPageId,'network');
  pages.pop();
  assert.ok(!isLayout(sample));
});

test('validates navigation cards within their dashboard and leaves them out of visibility reports', () => {
  assert.ok(isLayout(layout));
  assert.deepEqual(panelVisibility(layout, true, new Set([button.id])).cards, []);
  for (const bad of [
    { navigation: { ...button.navigation, targetPageId: 'wide' } },
    { navigation: { ...button.navigation, targetPageId: 'missing' } },
    { navigation: { ...button.navigation, targetPageId: undefined } },
    { navigation: { ...button.navigation, action: 'next' } },
    { navigation: { ...button.navigation, icon: 'unknown' } },
    { navigation: { ...button.navigation, size: 'huge' } },
    { navigation: null }, { navigation: undefined }, { metric: 'cpu' }, { chart: true }, { bar: true },
  ]) {
    const candidate = structuredClone(layout);
    candidate.dashboards.portrait.pages[0].cards[0] = { ...button, ...bad };
    assert.ok(!isLayout(candidate), JSON.stringify(bad));
  }
  for (const action of ['next', 'previous', 'togglePin']) {
    const candidate = structuredClone(layout);
    candidate.dashboards.portrait.pages[0].cards[0].navigation = { action, icon: 'none', size: 'small' };
    assert.ok(isLayout(candidate));
  }
});
test('removes or retargets incoming buttons as one undoable page deletion', () => {
  const linked = structuredClone(layout);
  const keep = { id: 'cpu', label: 'ЦП', metric: 'cpu', color: '#70e3ba', bar: true };
  linked.dashboards.portrait.pages[0].cards.push(keep);
  linked.dashboards.portrait.pages[0].responsiveOrder = ['cpu', 'to-network'];
  linked.dashboards.portrait.pages.push({ id: 'other', name: 'Данные', cards: [{ ...button, id: 'another-link' }] });
  const initial = { draft: receiveLayout(null, linked), past: [], future: [] };
  const remove = resolution => recordEdit(initial, draft => removePage(draft, 'portrait', 'network', resolution), 'portrait');

  assert.equal(countPageLinks(linked.dashboards.portrait.pages, 'network'), 2);
  assert.strictEqual(remove(), initial);
  assert.strictEqual(remove({ type: 'redirect', targetPageId: 'wide' }), initial);
  assert.strictEqual(remove({ type: 'redirect', targetPageId: 'network' }), initial);
  const removed = remove({ type: 'delete' });
  const keptPages = removed.draft.dashboards.portrait.pages;
  assert.deepEqual(keptPages.map(page => page.id), ['overview', 'other']);
  assert.deepEqual(keptPages.map(page => page.cards), [[keep], []]);
  assert.deepEqual(keptPages[0].responsiveOrder, ['cpu']);
  const redirected = remove({ type: 'redirect', targetPageId: 'other' });
  assert.deepEqual(redirected.draft.dashboards.portrait.pages.map(page =>
    page.cards[0].navigation.targetPageId), ['other', 'other']);
  for (const result of [removed, redirected]) {
    assert.ok(isLayout(layoutForPublication(result.draft)));
    const undone = travelHistory(result, 'undo');
    assert.deepEqual(undone.draft.dashboards, linked.dashboards);
    assert.deepEqual(travelHistory(undone, 'redo').draft.dashboards, result.draft.dashboards);
  }
});

test('keeps an action or icon edit in draft history and publication', () => {
  const initial = { draft: receiveLayout(null, layout), past: [], future: [] };
  const change = recordEdit(initial, draft => editCards(draft, 'portrait', cards => cards.map(card => ({
    ...card, navigation: { action: 'togglePin', icon: 'pin', size: 'small' },
  }))));
  assert.ok(isDirty(change.draft));
  assert.deepEqual(layoutForPublication(change.draft).dashboards.portrait.pages[0].cards[0].navigation,
    { action: 'togglePin', icon: 'pin', size: 'small' });
  assert.deepEqual(travelHistory(change, 'undo').draft.dashboards, layout.dashboards);
});

test('duplicates self-links and adapts unavailable targets when copying orientations', () => {
  const source = structuredClone(layout.dashboards.portrait.pages[0]);
  source.cards.push({ ...button, id: 'self', navigation: { ...button.navigation, targetPageId: source.id } });
  const destination = layout.dashboards.landscape.pages;
  assert.equal(countUnavailableNavigationTargets(source, destination), 1);
  const duplicate = clonePage(source, 'duplicate', card => card.id + '-duplicate');
  assert.deepEqual(duplicate.cards.map(card => card.navigation.targetPageId), ['network', 'duplicate']);
  const copy = adaptNavigationForPageCopy(duplicate, destination);
  assert.deepEqual(copy.cards.map(card => card.navigation), [
    { action: 'next', icon: 'arrowRight', size: 'medium' },
    { action: 'page', icon: 'arrowRight', size: 'medium', targetPageId: 'duplicate' },
  ]);
  const draft = receiveLayout(null, layout);
  assert.strictEqual(insertPage(draft, 'landscape', duplicate), draft);
  assert.ok(isLayout(layoutForPublication(insertPage(draft, 'landscape', copy))));
  assert.deepEqual(source.cards.map(card => card.navigation.targetPageId), ['network', 'overview']);
});

test('buttons run manual selection by stable ID, wrap by order and use the pin control', () => {
  const pages = layout.dashboards.portrait.pages;
  const executed = [];
  const selection = { select: (id, direction) => executed.push([id, direction]), togglePin: () => executed.push('pin') };
  runNavigationButton(button.navigation, [...pages].reverse(), 'overview', selection);
  runNavigationButton({ action: 'previous' }, pages, 'overview', selection);
  runNavigationButton({ action: 'next' }, pages, 'network', selection);
  runNavigationButton({ action: 'togglePin' }, pages, 'overview', selection);
  runNavigationButton({ action: 'next' }, [pages[0]], 'overview', selection);
  runNavigationButton({ action: 'page', targetPageId: 'overview' }, pages, 'overview', selection);
  assert.deepEqual(executed, [['network', undefined], ['network', 'previous'], ['overview', 'next'], 'pin']);
});
