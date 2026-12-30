import assert from 'node:assert/strict';
import test from 'node:test';
import { isDirty, isLayout, layoutForPublication, receiveLayout, recordEdit, panelVisibility, travelHistory, editCards } from '../src/model.ts';
import * as widgets from '../src/widgets.ts';

const title = { id:'title', kind:'text', text:'GPU', x:10,y:0,w:180,h:32, color:'#eeeeee',open:['text','color'] };
const widget = { id:'gpu-kit', name:'Датчик', width:320,height:180, layers:[title] };
test('only volume steps accept 1..100, and only audio layers select an executable', () => {
  const valid = patch => widgets.validWidget({...widget,layers:[{...title,open:[],kind:'button',action:'volumeUp',...patch}]});
  for (const step of [undefined,1,5,100]) assert.ok(valid({step,app:'Player.exe'}));
  for (const patch of [{step:0},{step:101},{step:1.5},{app:''},{app:'Приложение'},{action:'play',app:'x.exe'},
    {action:'disconnect',step:5},{action:'page'},{action:'run'},{kind:'track'}]) assert.equal(valid(patch),false);
  assert.ok(valid({action:'page',targetPageId:'page-2'}));
});
test('ready navigation and player produce independent editable controls', () => {
  for (const [id, actions] of [['navigation.button',['next']], ['media.player',['previousTrack','playPause','nextTrack']]]) {
    const option = {id,label:'Копия',color:'#abcdef'};
    const copy = widgets.fromReady(option);
    assert.ok(widgets.validWidget(copy));
    assert.deepEqual(copy.layers.filter(l => l.kind === 'button').map(l => l.action), actions);
    if (id === 'media.player') for (const kind of ['track','artist','cover','playback'])
      assert.ok(copy.layers.some(l => l.kind === kind));
    copy.layers.at(-1).action = 'pause';
    assert.notEqual(widgets.fromReady(option).layers.at(-1).action, 'pause');
  }
});
test('a responsive publication accepts nested layers but rejects invalid trees and dimensions', () => {
  const row = {...title, id:'row', kind:'row', open:[], gap:8, widthMode:'fill', alignX:'between'};
  const group = {...row, id:'box', kind:'group', parent:'row', locked:true, rotation:-30};
  const value = {...title, parent:'box', opacity:0.6, hidden:true, heightMode:'hug'};
  const sample = {...widget, mode:'responsive', layers:[value, group, row]};
  assert.ok(widgets.validWidget(sample));
  assert.equal(widgets.validWidget({...sample, mode:'page'}),false);
  for (const patch of [{parent:'box'}, {parent:'unknown'}, {parent:'title'}, {gap:-1}, {hidden:1},
    {widthMode:'auto'}, {alignY:'left'}, {opacity:2}, {rotation:Infinity}, {minH:24,maxH:12}]) {
    assert.equal(widgets.validWidget({...sample, layers:[value,group,{...row,...patch}]}),false,JSON.stringify(patch));
  }
});
const page = (id,cards) => ({id, name:id, cards, responsiveOrder:cards.map(c=>c.id)});
function draft() {
  const small = {...widgets.widgetCard(widget), overrides:{'title:text':'Мой GPU','title:color':'#ff0000'}};
  const large = {...widgets.widgetCard(widget), rect:{x:0,y:0,w:800,h:800}};
  return receiveLayout(null,{version:7,dashboards:{
    portrait:{pages:[page('one',[small])]},landscape:{pages:[page('two',[large])]},
  }});
}

test('resources match layer types and replacing a font updates both orientations and undo history without touching saved cards',()=>{
  const font='a'.repeat(64)+'.ttf', replacement='b'.repeat(64)+'.otf', image='c'.repeat(64)+'.svg';
  const art={...widget,layers:[{...title,resource:font},
    {...title,kind:'icon',open:[],id:'logo',resource:image}]};
  assert.ok(widgets.validWidget(art));
  for(const invalid of [{...title,resource:image},{...art.layers[1],resource:font},
    {...art.layers[1],resource:'../image.png'},{...art.layers[1],resource:undefined}])
    assert.equal(widgets.validWidget({...widget,layers:[invalid]}),false);
  const initial=draft();
  for(const dashboard of Object.values(initial.dashboards)) dashboard.pages[0].cards[0].widget=art;
  const history=recordEdit({draft:initial,past:[],future:[]},d=>editCards(d,'portrait',()=>[]));
  const uses=widgets.resourceUses(history,font);
  assert.equal(uses.length,2);
  assert.match(uses[0],/Горизонтально · .*two/);
  assert.match(uses[1],/История черновика · Вертикально · .*one/);
  const removed=recordEdit(history,d=>editCards(d,'landscape',()=>[]));
  assert.equal(widgets.resourceUses(removed,font).filter(place=>place.startsWith('История черновика')).length,2);
  const undone=travelHistory(widgets.replaceResource(removed,font,replacement),'undo');
  assert.equal(undone.draft.dashboards.landscape.pages[0].cards[0].widget.layers[0].resource,replacement);
  const updated=widgets.replaceResource(history,font,replacement);
  const restored=travelHistory(updated,'undo').draft;
  for(const dashboard of Object.values(restored.dashboards))
    assert.deepEqual(dashboard.pages[0].cards[0].widget.layers.map(l=>l.resource),[replacement,image]);
  assert.equal(restored.saved.dashboards.portrait.pages[0].cards[0].widget.layers[0].resource,font);
  assert.equal(restored.dashboards.portrait.pages[0].cards[0].overrides['title:text'],'Мой GPU');
});

test('saving in both orientations removes only withdrawn overrides and leaves publication intact',()=>{
  const initial=draft();
  const updated={...widget,layers:[{...title,color:'#123456',open:['text']}]};
  const change=widgets.planChange(initial,widget.id,updated);
  assert.equal(change.uses.length,2);
  const cardId = initial.dashboards.portrait.pages[0].cards[0].id;
  assert.deepEqual(change.removed,[{id:cardId + ':title:color',place:'Вертикально · one · 1. Датчик',layer:1,field:'color'}]);
  const next=recordEdit({draft:initial,past:[],future:[]},()=>change.draft).draft;
  assert.ok(isDirty(next));
  const layout=layoutForPublication(next);
  assert.ok(isLayout(layout));
  const card=layout.dashboards.portrait.pages[0].cards[0];
  assert.deepEqual(card.overrides,{'title:text':'Мой GPU'});
  assert.equal(widgets.resolveLayer(card.widget.layers[0],card.overrides).text,'Мой GPU');
  assert.equal(layout.dashboards.landscape.pages[0].cards[0].widget.layers[0].color,'#123456');
  assert.equal(initial.saved.dashboards.portrait.pages[0].cards[0].widget.layers[0].color,'#eeeeee');
});

test('override warnings distinguish cards on identically named pages and deduplicate page history', () => {
  const initial = draft();
  const pages = initial.dashboards.portrait.pages;
  const other = { ...widgets.widgetCard(widget), overrides: { 'title:color': '#0000ff' } };
  pages.push({ ...page('another', [other]), name: pages[0].name });
  assert.ok(isLayout(layoutForPublication(initial)));
  const history = recordEdit({ draft: initial, past: [], future: [] }, current =>
    editCards(current, 'portrait', cards => cards.map(card => ({ ...card, label: 'Renamed' })), 'one'));
  const updated = { ...widget, layers: [{ ...title, open: ['text'] }] };
  const plan = widgets.planWidgetSave(history, updated);
  assert.equal(plan.removed.length, 2);
  assert.ok(plan.removed.every(loss => !loss.place.includes('История')));
  assert.equal(new Set(plan.removed.map(loss => loss.place)).size, 2);
  const current = widgets.planWidgetSave({ draft: initial, past: [], future: [] }, updated);
  assert.equal(new Set(current.removed.map(loss => loss.place)).size, 2);
});

test('withdrawing a parameter warns about overrides recoverable only through page undo',()=>{
  const history = recordEdit({draft:draft(),past:[],future:[]}, current => editCards(current,'portrait',()=>[]));
  const updated = {...widget,layers:[{...title,open:['text']}]};
  const plan = widgets.planWidgetSave(history,updated);
  assert.deepEqual(plan.removed.map(item=>item.field),['color']);
  assert.match(plan.removed[0].place,/История/);
  const restored = travelHistory(plan.history,'undo').draft.dashboards.portrait.pages[0].cards[0];
  assert.deepEqual(restored.overrides,{'title:text':'Мой GPU'});
});

test('saving a linked widget leaves page undo and redo focused on page edits',()=>{
  const updated = {...widget, mode:'stretch'};
  const pageEdit = recordEdit({draft:draft(),past:[],future:[]}, current =>
    editCards(current,'portrait',cards=>cards.map(card=>({...card,rect:{x:10,y:15,w:300,h:200}}))));
  const saved = widgets.planWidgetSave(pageEdit,updated).history;
  const undo = travelHistory(saved,'undo');
  const card = state => state.draft.dashboards.portrait.pages[0].cards[0];
  assert.equal(card(undo).rect,undefined);
  assert.equal(card(undo).widget.mode,'stretch');
  const redo = travelHistory(widgets.planWidgetSave(undo,{...widget,mode:'responsive'}).history,'redo');
  assert.equal(card(redo).rect.x,10);
  assert.equal(card(redo).widget.mode,'responsive');
  assert.equal(redo.draft.saved.dashboards.portrait.pages[0].cards[0].widget.mode,undefined);
});

test('replace all instances or remove them, including Responsive order, without touching duplicates',()=>{
  const initial=draft();
  const copy={...widget,id:'copy',name:'Копия'};
  const first=initial.dashboards.portrait.pages[0];
  const other=widgets.widgetCard(copy);
  first.cards.push(other);
  first.responsiveOrder.unshift(other.id);
  const replacement=widgets.planChange(initial,widget.id,copy);
  assert.equal(replacement.draft.dashboards.landscape.pages[0].cards[0].rect.w,800);
  assert.equal(replacement.draft.dashboards.portrait.pages[0].cards[0].widget.id,'copy');
  const removed=widgets.planChange(initial,widget.id);
  assert.deepEqual(removed.draft.dashboards.portrait.pages[0].responsiveOrder,[other.id]);
  assert.deepEqual(removed.draft.dashboards.landscape.pages[0].cards,[]);
  assert.ok(isLayout(layoutForPublication(removed.draft)));
});

test('zero, missing sensor, thresholds and history gaps have distinct output',()=>{
  const layer={...title,kind:'value',source:'gpu.temp',precision:1,prefix:'GPU ',unit:'°C',fallback:'Нет датчика',
    thresholds:[{at:80,color:'#ff0000'},{at:60,color:'#ff8800'}]};
  assert.equal(widgets.presentation(layer,{value:0,unit:''}).text,'GPU 0,0 °C');
  assert.equal(widgets.presentation(layer,{value:null,unit:''}).text,'Нет датчика');
  assert.equal(widgets.presentation(layer,{value:80,unit:''}).color,'#ff0000');
  assert.equal(widgets.presentation(layer,{value:60,unit:''}).color,'#ff8800');
  assert.equal(widgets.presentation(layer,{value:59,unit:''}).color,'#eeeeee');
  assert.equal(widgets.historyPath([[0,10],[200,20],[500,null],[800,40],[1000,0]],'%').match(/M/g).length,2);
});

test('a swipe reports each widget once and a cancelled swipe drops the adjacent one',()=>{
  const layout=layoutForPublication(draft());
  const [{cards:[a]}]=layout.dashboards.portrait.pages;
  const b=widgets.widgetCard(widget);
  layout.dashboards.portrait.pages.push(page('next',[b]));
  const ids=new Set([a.id,b.id]);
  assert.deepEqual(panelVisibility(layout,true,ids,'portrait','one','next').cards,[a.id,b.id]);
  assert.deepEqual(panelVisibility(layout,true,ids,'portrait','one').cards,[a.id]);
  a.overrides['title:source']='cpu';
  assert.equal(isLayout(layout),false);
});

test('ready GPU composition can be edited and duplicated independently',()=>{
  const gpu={id:'gpu',label:'Загрузка GPU',color:'#abcdef',bar:true,intervals:[2000,1000,500]};
  const custom=widgets.fromReady(gpu);
  const copy=widgets.duplicateWidget(custom);
  assert.notEqual(copy.id,custom.id);
  assert.ok(widgets.validWidget(copy));
  assert.ok(copy.layers.some(layer=>layer.source==='gpu' && layer.kind==='bar'));
  copy.layers[0].color='#ffffff';
  assert.equal(custom.layers[0].color,'#abcdef');
  assert.equal(gpu.color,'#abcdef');
});

test('a watched process copy has separate CPU and RAM with a real zero and a stopped app fallback',()=>{
  const ready={id:'process.watch',label:'Выбранный процесс',color:'#abcdef',intervals:[5000,3000,1000]};
  const copy=widgets.fromReady(ready);
  const [cpu,ram]=copy.layers.filter(l=>l.kind==='value');
  assert.equal(cpu.source,'process.watch:phoneboard.exe');
  assert.equal(ram.source,'process.watch:phoneboard.exe:ram');
  assert.ok(widgets.validWidget(copy,{[ram.id+':source']:'process.watch:Editor.exe:ram'}));
  assert.equal(widgets.validWidget(copy,{[ram.id+':source']:'process.watch:c:/file.exe:ram'}),false);
  const switched=widgets.resolveLayer(cpu,{[cpu.id+':source']:ram.source});
  assert.equal(widgets.presentation(switched,{value:34,unit:'МиБ'}).text,'34,0 МиБ');
  assert.equal(widgets.presentation({...cpu,precision:0,prefix:'CPU '},{value:0,unit:'%'}).text,'CPU 0 %');
  assert.equal(widgets.presentation({...ram,fallback:'Закрыто'},{value:null,unit:'МиБ'}).text,'Закрыто');
  ram.source='process.watch:other.exe:ram';
  assert.equal(widgets.fromReady(ready).layers.at(-1).source,'process.watch:phoneboard.exe:ram');
});

test('widget snapshots reject malformed content before rendering or applying overrides',()=>{
  const layout = layoutForPublication(draft());
  const card = layout.dashboards.portrait.pages[0].cards[0];
  for (const invalid of [{text:{}}, {open:['color','color','text']}, {font:0}, {w:8193}, {max:-1}]) {
    card.widget = {...widget, layers:[{...title,...invalid}]};
    assert.equal(isLayout(layout),false,JSON.stringify(invalid));
  }
});

test('both top templates expose five independent names and values with validated rank overrides',()=>{
  for(const id of ['processes.cpu','processes.ram']){
    const copy=widgets.fromReady({id,label:'Топ',color:'#abcdef',intervals:[5000,3000,1000]});
    assert.ok(widgets.validWidget(copy));
    const rows=copy.layers.filter(l=>l.kind==='value');
    assert.deepEqual(rows.map(l=>l.source),[1,2,3,4,5].flatMap(n=>[id+':'+n+':name',id+':'+n+':value']));
    assert.equal(widgets.presentation({...rows[8],fallback:'Нет строки'},{value:null,unit:''}).text,'Нет строки');
    const chart={...rows[1],kind:'chart',open:['source']};
    const plot={...copy,layers:[chart]};
    assert.ok(widgets.validWidget(plot));
    for(const suffix of ['0:value','6:value','5:name','3:unknown']){
      assert.equal(widgets.validWidget(plot,{[chart.id+':source']:id+':'+suffix}),false);
    }
  }
});

test('PC date and time render verbatim even on a panel with different local time',()=>{
  const time={...title,kind:'value',source:'pc.clock:time',open:['source'],prefix:'ПК ',unit:'%',fallback:'Нет связи'};
  const clock={...widget,layers:[time]};
  for(const format of ['date','dm','time','hm']){
    assert.ok(widgets.validWidget(clock,{'title:source':'pc.clock:'+format}));
  }
  assert.equal(widgets.presentation(time,{value:'23:59:58',unit:''}).text,'ПК 23:59:58');
  assert.equal(widgets.presentation(time).text,'Нет связи');
  assert.equal(widgets.validWidget(clock,{'title:source':'pc.clock:unknown'}),false);
  assert.equal(widgets.validWidget({...widget,layers:[{...time,kind:'chart'}]}),false);
});

test('a draft can preview RAM measured for an existing EXE with different casing',()=>{
  const ram={value:34,unit:'МиБ'};
  const metrics={values:{'process.watch:player.exe:ram':ram}};
  assert.equal(widgets.widgetReading('process.watch:Player.EXE:ram',metrics),ram);
  assert.equal(widgets.widgetReading('process.watch:Player.EXE',metrics),undefined);
});
