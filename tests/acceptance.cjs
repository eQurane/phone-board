// Phone Board 0.9. Follow a publication from the first pairing to a second PC.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { join } = require('node:path');

module.exports = async function check({url, samples, send, admin, mobile, until, connect, disconnect, restart, replacePhone, switchPC}) {
  const app = process.env.PHONEBOARD_TEST_MIXER;
  if (app) assert.match(app,/^phoneboard-[a-f0-9]+\.exe$/i);
  const widget = {id:'sound',name:'Регулятор',width:240,height:120,layers:[
    {id:'title',kind:'text',text:'Уровень',color:'#abcdef',x:5,y:5,w:210,h:40,open:['color']},
    {id:'gain',kind:'button',action:'volumeUp',app:app || 'absent.exe',step:5,
      color:'#ffffff',x:5,y:60,w:210,h:50,open:[]},
  ]};
  const card = {id:'first',metric:'widget',label:widget.name,bar:false,color:'#ffffff',widget,
    rect:{x:100,y:100,w:500,h:300}};
  const mixer = {id:'mix',metric:'media.mixer',label:'Микшер',bar:false,color:'#ffffff'};
  const portrait = {rotation:{enabled:true,interactionPauseSeconds:120},pages:[
    {id:'first-page',name:'Обзор',cards:[card],rotation:{included:true,durationSeconds:120}},
    {id:'second-page',name:'Звук',cards:[mixer,{...card,id:'second',rect:undefined,overrides:{'title:color':'#ff9900'}}]},
  ]};
  await admin('library',{...await admin('library'),widgets:[widget]});
  await admin('publish',{version:1,orientation:'portrait',dashboards:{
    portrait,landscape:{pages:[{id:'wide',name:'Альбом',cards:[]}]},
  }});
  const browser = await chromium.launch({channel:'chrome',headless:true});
  try {
    const editor = await browser.newPage({viewport:{width:1440,height:900}});
    const panel = await browser.newPage({viewport:{width:420,height:860}});
    const errors = [];
    for (const page of [editor,panel]) {
      page.setDefaultTimeout(6000);
      page.on('pageerror',error=>errors.push(error.message));
    }
    const button = (page,name) => page.getByRole('button',{name,exact:true});
    const click = name => button(editor,name).click();
    const emit = event => panel.evaluate(data=>window.postMessage(JSON.stringify(data),'*'),event);
    await panel.addInitScript(()=>{
      window.sent=[];
      window.commands=[];
      window.PhoneBoard={postMessage:raw=>{
        const message = JSON.parse(raw);
        if (message.type==='command' || message.type==='discordCommand') window.commands.push(message);
        window.sent.push(message);
      }};
    });
    await panel.goto(pathToFileURL(join(__dirname,'../web/dist/panel/index.html')).href);
    const offers = () => samples.filter(m=>m.type==='layout');
    const soundPage = async () => {
      const report = await panel.waitForFunction(()=>window.sent.findLast(m=>
        m.type==='visibility' && m.cards.includes('second') && !m.cards.includes('first')));
      send(await report.jsonValue());
    };
    // Stand in for the Android transport. Only the WebView's own visible cards
    // can confirm a switch. Never synthesize a successful screen report.
    async function present(expected) {
      await until(()=>offers().some(expected));
      const offer = offers().at(-1);
      assert.ok(expected(offer));
      const {version,live,returning} = offer;
      samples.length=0;
      await emit({type:'target',version,returning});
      const layout = await mobile(live ? '/live/'+version : '/layout');
      assert.equal(layout.version,version);
      if (live) Object.assign(layout,{livePage:offer.page,liveSelection:offer.selection});
      send({type:'saved',version});
      await until(()=>samples.some(m=>m.type==='present' && m.version===version));
      await panel.evaluate(()=>window.sent=[]);
      await emit({type:'layout',layout});
      await emit({type:'foreground'});
      const visible = await panel.waitForFunction(v=>window.sent.find(m=>
        m.type==='visibility' && m.visible && m.version===v && m.cards.length),version);
      send({...await visible.jsonValue(),committed:true});
      return layout;
    }
    const synced = version => until(async()=>{
      const state = await admin('state');
      return !state.live.run && state.delivery.confirmed && state.delivery.applied===version;
    });
    await until(()=>offers().some(m=>m.version===2));
    const workingHash = offers().find(m=>m.version===2).sha256;
    const working = await present(m=>m.version===2);
    await synced(2);
    await button(panel,'Звук').click();
    await panel.getByText('Микшер',{exact:true}).waitFor();
    await button(panel,'Закрепить').click();
    const pinned = panel.getByRole('button',{name:'Закрепить',pressed:true});
    await pinned.waitFor();
    await soundPage();
    await editor.goto(url());
    await click('Live Preview');
    const live = m=>m.live;
    await present(live);
    await button(panel,'Завершить Live Preview').waitFor();
    const title = panel.locator('svg text').filter({hasText:'Уровень'});
    const start = await title.boundingBox();
    const box = await editor.locator('.preview .dashboard-card-position').first().boundingBox();
    await editor.mouse.move(box.x+20,box.y+20);
    await editor.mouse.down();
    await editor.mouse.move(box.x+60,box.y+60,{steps:5});
    await editor.mouse.up();
    const moved = await present(live);
    assert.ok((await title.boundingBox()).x>start.x);
    await click('Виджеты');
    const library = editor.getByRole('dialog',{name:'Библиотека виджетов'});
    await library.getByText(widget.name,{exact:true}).click();
    await library.getByRole('tree').getByText('Уровень',{exact:true}).click();
    await library.getByLabel('Цвет',{exact:true}).fill('#cc77ff');
    await editor.keyboard.press('Tab');
    const edited = await present(live);
    assert.equal(await title.getAttribute('fill'),'#cc77ff');
    await button(panel,'Звук').click();
    await panel.locator('text[fill="#ff9900"]').waitFor();
    assert.equal((await admin('library')).widgets[0].layers[0].color,'#abcdef');
    assert.equal((await admin('history')).length,2);
    console.log('PASS: paired editor and panel show the moved card and both widget colors');
    await soundPage();
    async function raiseVolume(version,id,from) {
      const media = () => samples.findLast(m=>m.type==='media' && m.version===version);
      const channels = () => media()?.media.mixer?.apps.filter(c=>c.label===app);
      await until(()=>channels()?.length===1);
      const [channel] = channels();
      assert.equal(channel.ambiguous,false);
      assert.equal(channel.volume,from);
      await emit(media());
      await button(panel,'Громче').click();
      const command = await panel.evaluate(()=>window.commands.at(-1));
      assert.deepEqual(command,{type:'command',id,version,card:'second',
        button:'gain',action:'volumeUp',target:channel.id});
      send(command);
      const ack = ()=>samples.find(m=>m.type==='ack' && m.id===id);
      await until(ack);
      assert.equal(ack().ok,true);
      // Lose the second acknowledgement with the connection, after Windows acted.
      if (id===1) await emit(ack());
      await until(()=>channels()?.[0].volume===from+5);
      await emit(media());
      const slider = panel.getByRole('slider',{name:'Громкость · '+app,exact:true});
      await until(async()=>await slider.inputValue()===String(from+5));
      assert.equal(await panel.getByText(/ПК не ответил|Действие не выполнено/).count(),0);
      console.log('PASS: isolated session volume',from,'->',from+5);
    }
    if (app) await raiseVolume(edited.version,1,37);
    await button(panel,'Обзор').click();
    await panel.getByRole('button',{name:'Закрепить',pressed:false}).waitFor();
    const overview = await panel.waitForFunction(()=>{
      const last = window.sent.findLast(m=>m.type==='visibility');
      return last?.cards.length===1 && last.cards[0]==='first' && last;
    });
    send(await overview.jsonValue());
    await button(panel,'Завершить Live Preview').click();
    send(await panel.evaluate(()=>window.sent.find(m=>m.type==='endPreview')));
    await present(m=>m.returning && m.version===2);
    await synced(2);
    await pinned.waitFor();
    assert.equal(await button(panel,'Звук').getAttribute('aria-current'),'page');
    await click('Сохранить');
    await library.getByText(widget.name,{exact:true}).waitFor();
    await click('Закрыть');
    await editor.locator('.page-option').filter({hasText:'Звук'}).click();
    const name = editor.locator('.inspector input[type=text]').first();
    await name.fill('Опубликованный микшер');
    await click('Применить');
    await until(()=>offers().some(m=>m.version===3));
    await name.fill('Следующий черновик');
    await emit({type:'target',version:3});
    if (app) await raiseVolume(2,2,42);
    assert.equal((await admin('state')).delivery.applied,2);
    await emit({type:'offline'});
    await disconnect();
    await editor.locator('summary').filter({hasText:'Ожидание подключения'}).waitFor();
    samples.length=0;
    await connect();
    send({type:'resume',version:2,sha256:workingHash});
    await until(()=>samples.some(m=>m.type==='present' && m.version===2));
    await panel.evaluate(()=>window.sent=[]);
    await emit({type:'layout',layout:working});
    await soundPage();
    const published = await present(m=>m.version===3);
    await synced(3);
    await pinned.waitFor();
    await panel.getByText('Опубликованный микшер',{exact:true}).waitFor();
    await editor.locator('summary').filter({hasText:'Синхронизировано'}).waitFor();
    await editor.getByText('Есть неопубликованные изменения',{exact:true}).waitFor();
    assert.deepEqual(await panel.evaluate(()=>window.commands.map(m=>m.id)),app ? [1,2] : [],
      'reconnecting must not replay an unacknowledged command');
    const overviewCard = layout=>layout.dashboards.portrait.pages.find(p=>p.id==='first-page').cards.find(c=>c.id==='first');
    assert.deepEqual(overviewCard(published).rect,overviewCard(moved).rect);
    assert.equal(overviewCard(published).widget.layers[0].color,'#cc77ff');
    assert.equal(overviewCard(working).widget.layers[0].color,'#abcdef');
    await editor.goto('about:blank');
    await disconnect();
    await editor.goto(url());
    await click('Телефон');
    await click('Экран');
    const rotation = editor.getByLabel('Поворот телефона');
    assert.equal(await rotation.inputValue(),'auto');
    await rotation.selectOption('reverseLandscape');
    await editor.getByText('Сохранено на ПК · Ожидание подключения').waitFor();
    await editor.getByLabel('Системная яркость').uncheck();
    await until(async()=> (await admin('state')).panelSettings.values.brightness===50);
    await editor.goto('about:blank');
    await restart();
    await editor.goto(url());
    await editor.waitForFunction(()=>document.querySelector('.inspector input[type=text]')?.value==='Следующий черновик');
    assert.deepEqual(await mobile('/layout'),published);
    assert.equal((await admin('history')).length,3);
    samples.length=0;
    await connect();
    await until(()=>samples.some(m=>m.type==='panelSettings'));
    const {revision,values}=samples.find(m=>m.type==='panelSettings');
    assert.deepEqual(values,{orientation:'reverseLandscape',brightness:50,fullscreen:true,keepOn:true,
      releaseSeconds:60,dim:false,dimMinutes:5,dimLevel:10,oled:false});
    await click('Телефон');
    await click('Экран');
    send({type:'panelSettingsResult',revision,error:'Ошибка окна Android'});
    await editor.getByText(/Ошибка окна Android/).waitFor();
    await editor.getByLabel('Защита OLED').check();
    await until(()=>samples.some(m=>m.type==='panelSettings' && m.values.oled));
    send({type:'panelSettingsResult',revision});
    await editor.getByText('Сохранено на ПК · Ожидание подтверждения').waitFor();
    send({type:'panelSettingsResult',revision:revision+1});
    await editor.getByText('Сохранено на ПК · Применено на телефоне').waitFor();
    const changeNumber=async (label,key,value)=>{
      const field=editor.getByLabel(label,{exact:true});
      await field.fill(String(value));
      await field.press('Enter');
      await until(async()=> (await admin('state')).panelSettings.values[key]===value);
    };
    await changeNumber('Яркость окна, %','brightness',1);
    await changeNumber('Яркость окна, %','brightness',100);
    await changeNumber('После потери связи, с','releaseSeconds',0);
    await click('Включить затемнение');
    await changeNumber('Затемнять до, %','dimLevel',17);
    await editor.getByLabel('Затемнять после бездействия').uncheck();
    await click('Включить затемнение');
    await until(async()=> (await admin('state')).panelSettings.values.dim);
    assert.equal((await admin('state')).panelSettings.values.dimLevel,17);
    await admin('panel-settings',{...values,brightness:101},400);
    await click('Поведение панели');
    const pin = editor.getByLabel('Закреплять приложение');
    assert.equal(await pin.count(),1);
    assert.equal(await pin.isChecked(),false);
    assert.ok(await pin.isDisabled());
    const report = {type:'behavior',device:'1234567890abcdef1234567890abcdef',pinned:false,home:false};
    send(report);
    const home=editor.getByLabel('Использовать как главный экран');
    const power=editor.getByLabel('Не выключать экран при зарядке');
    assert.equal(await home.isChecked(),false);
    assert.equal(await power.isChecked(),false);
    editor.once('dialog',dialog=>dialog.dismiss());
    await power.click();
    assert.equal((await admin('state')).behavior.power,false);
    editor.on('dialog',dialog=>dialog.accept());
    await power.click();
    await editor.getByText('Для питания нужен ADB.').waitFor();
    await home.click();
    await until(()=>samples.some(m=>m.type==='behavior' && m.action==='home' && m.enable));
    send({...report,home:true});
    await editor.getByText('Главный экран — Phone Board',{exact:true}).waitFor();
    await home.click();
    await until(()=>samples.some(m=>m.type==='behavior' && m.action==='home' && !m.enable));
    send(report);
    await editor.getByText('Выбран другой главный экран',{exact:true}).waitFor();
    await pin.click();
    await until(()=>pin.isChecked());
    await until(()=>samples.some(m=>m.type==='behavior' && m.action==='pin' && m.enable));
    send({...report,error:'Android отклонил закрепление'});
    await editor.getByText(/Android отклонил закрепление/).waitFor();
    send({...report,pinned:true});
    await editor.getByText('Приложение закреплено',{exact:true}).waitFor();
    const firstSession=(await admin('state')).panelSession;
    await disconnect();
    await click('Хранилище');
    await click('Удалить все данные с ПК');
    await editor.getByText(/Осталось восстановить.*закрепление/).waitFor();
    await click('Отмена');
    assert.ok((await admin('state')).paired);
    await click('Подключение');
    await click('Отвязать телефон');
    await editor.getByText(/Осталось восстановить.*закрепление/).waitFor();
    assert.ok((await admin('state')).paired);
    await click('Отвязать без восстановления');
    await until(async()=>!(await admin('state')).paired);
    await editor.getByText(/Прежний телефон.*закрепление приложения/).waitFor();
    assert.equal((await admin('state')).behavior.actual,null);
    samples.length=0;
    await replacePhone();
    send({...report,device:'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'});
    await click('Поведение панели');
    await editor.getByText(/Пересмотрите сохранённые настройки/).waitFor();
    await editor.getByText(/Прежний телефон.*закрепление приложения/).waitFor();
    assert.equal(await pin.isChecked(),true);
    await editor.getByText('Приложение не закреплено',{exact:true}).waitFor();
    await admin('behavior',{session:firstSession,action:'pin',enable:true},409);
    assert.ok(!samples.some(m=>m.type==='behavior'));
    await click('Запросить закрепление');
    await until(()=>samples.some(m=>m.type==='behavior' && m.action==='pin'));
    console.log('PASS: Android behavior consent, offline recovery and replacement phone');
    assert.deepEqual(await mobile('/layout'),published);
    assert.equal((await admin('history')).length,3);
    console.log('PASS: pin restored, publication delivered after reconnect, next draft survived restart');

    const settings=(await admin('state')).panelSettings.values;
    await disconnect();
    await click('Хранилище');
    await click('Удалить все данные с ПК');
    const [backup]=await Promise.all([editor.waitForEvent('download'),click('Экспортировать конфигурацию')]);
    assert.match(backup.suggestedFilename(),/\.phoneboard$/);
    const file=await backup.path();
    await click('Отмена');
    await editor.goto('about:blank');
    await switchPC();
    await editor.goto(url());
    const before=await admin('state');
    await click('Пакеты');
    await editor.getByLabel('Открыть пакет').setInputFiles(file);
    await click('Импортировать');
    await editor.getByRole('dialog').waitFor({state:'hidden'});
    const imported=await admin('state');
    assert.equal(imported.paired,false);
    assert.deepEqual(imported.layout,before.layout);
    assert.deepEqual(imported.panelSettings.values,settings);
    assert.equal(imported.behavior.pin,true);
    assert.deepEqual(imported.behavior.previous,[]);
    await mobile('/layout',null,403);

    await panel.reload();
    samples.length=0;
    await replacePhone();
    send({...report,device:'cccccccccccccccccccccccccccccccc'});
    await until(()=>samples.some(m=>m.type==='panelSettings'));
    const screen=samples.find(m=>m.type==='panelSettings');
    assert.deepEqual(screen.values,settings);
    send({type:'panelSettingsResult',revision:screen.revision});
    await until(async()=> (await admin('state')).behavior.available);
    assert.ok(!samples.some(m=>m.type==='behavior'),'import must not grant Android consent');
    assert.deepEqual(await present(m=>m.version===1),before.layout);
    await synced(1);
    await click('Live Preview');
    const preview=await present(live);
    assert.deepEqual(overviewCard(preview).widget.layers,overviewCard(published).widget.layers);
    await button(panel,'Звук').click();
    await panel.getByText('Опубликованный микшер',{exact:true}).waitFor();
    await panel.locator('text[fill="#ff9900"]').waitFor();
    assert.deepEqual(await mobile('/layout'),before.layout);
    assert.equal((await admin('history')).length,1);
    await click('Применить');
    const applied=await present(m=>!m.live && m.version===2);
    await synced(2);
    assert.deepEqual(applied.dashboards.landscape,published.dashboards.landscape);
    assert.deepEqual(applied.dashboards.portrait,preview.dashboards.portrait);
    assert.equal((await admin('history')).length,2);
    await click('Телефон');
    await click('Хранилище');
    await click('Очистить кеш и журналы');
    await editor.getByText('Кеш и журналы очищены.').waitFor();
    assert.deepEqual(await mobile('/layout'),applied);
    await click('Удалить все данные с ПК');
    await click('Подтвердить удаление с ПК');
    await editor.getByText(/Данные Phone Board удалены/).waitFor();
    assert.deepEqual(errors,[]);
    console.log('PASS: export before removal, new PC pairing, Live Preview, publication and cleanup');
  } finally { await browser.close(); }
};
