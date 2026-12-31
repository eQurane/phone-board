const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { mkdtemp } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createInterface } = require('node:readline');
const { chromium } = require('playwright-core');
const { cleanProfile } = require('./test-profile.cjs');

async function check() {
  const dir = await mkdtemp(join(tmpdir(), 'phoneboard-builder-'));
  const exe = process.env.PHONEBOARD_EXE || join(__dirname, '../target/x86_64-pc-windows-gnullvm/release/phoneboard.exe');
  let agent, url, browser;
  async function start() {
    agent = spawn(exe, ['--headless','--no-adb','--exit-on-eof'], {
      windowsHide:true, env:{...process.env, PHONEBOARD_TEST_PROFILE:dir}, stdio:['pipe','pipe','inherit'],
    });
    const output = createInterface({input:agent.stdout});
    url = await Promise.race([
      once(output,'line').then(([line]) => new URL(line)),
      once(agent,'exit').then(() => { throw Error('Agent startup failed'); }),
    ]);
    output.close();
  }
  async function stop() {
    if (agent?.pid && agent.exitCode === null) {
      const closed = once(agent,'close');
      agent.stdin.end();
      await closed;
    }
  }
  const errors = [];
  async function open(freeze = false) {
    const page = await browser.newPage({viewport:{width:1440,height:900}});
    if (freeze) {
      await page.clock.install({time:new Date(2026,0,1)});
      await page.clock.pauseAt(new Date(2026,0,1,0,1));
    }
    page.setDefaultTimeout(6000);
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(url.href);
    return page;
  }
  async function api(path, body) {
    const response = await fetch(url.origin+'/api/'+path,{headers:{Authorization:'Bearer '+url.hash.slice(1),
      'Content-Type':typeof body === 'string' ? 'application/octet-stream' : 'application/json'},
      method:body ? 'POST':'GET',body:typeof body === 'string' ? body : JSON.stringify(body)});
    assert.equal(response.status,200);
    return response.json();
  }
  try {
    await start();
    browser = await chromium.launch({channel:'chrome', headless:true});
    const original = (await api('state')).layout;
    const publications = await api('history');
    let page = await open(true);
    const button = name => page.getByRole('button',{name,exact:true});
    const click = name => button(name).click();
    const saved = () => page.getByText(/^Сохранён в \d\d:\d\d$/).waitFor();
    const label = page.locator('.inspector input[type=text]').first();
    await label.fill('Проверка');
    await page.clock.fastForward(400);
    await label.fill('Пауза');
    await page.clock.fastForward(499);
    assert.equal(await page.getByText(/^Сохранён в/).count(),0);
    await page.clock.fastForward(1);
    await saved();
    const observer = await open();
    await observer.getByText('Только просмотр').waitFor();
    const mirrored = text => observer.locator('.inspector input[type=text]').first().evaluate(el=>el.value).then(value=>assert.equal(value,text));
    await mirrored('Пауза');
    for (let i=0;i<13;i++) {
      await label.fill('Ввод '+i);
      await page.clock.fastForward(i===12 ? 199 : 400);
    }
    await mirrored('Пауза');
    await page.clock.fastForward(1);
    await observer.waitForFunction(()=>document.querySelector('.inspector input[type=text]').value==='Ввод 12');
    await page.locator('.preview').getByRole('combobox',{name:'Размещение'}).selectOption('free');
    await page.clock.fastForward(500);
    const card = '.preview .dashboard-card-position';
    const target = page.locator(card).first();
    const box = await target.boundingBox();
    await observer.locator(card).first().waitFor();
    const position = await observer.locator(card).first().getAttribute('style');
    await page.mouse.move(box.x+20,box.y+20);
    await page.mouse.down();
    await page.mouse.move(box.x+60,box.y+60);
    await page.mouse.up();
    // The browser clock is still stopped. No debounce can fire.
    await observer.waitForFunction(([selector,old])=>document.querySelector(selector).getAttribute('style')!==old,[card,position]);
    await observer.close();
    console.log('PASS: 500 ms idle, 5 s continuous input and immediate save after drag');
    await click('Добавить страницу');
    await click('Горизонтальный');
    await click('Добавить страницу');
    await saved();
    await page.getByText('Есть неопубликованные изменения').waitFor();
    await page.close();
    await stop();
    await start();
    page = await open();
    await saved();
    assert.equal(await button('Горизонтальный').getAttribute('aria-pressed'),'true');
    const selected = () => page.locator('.page-option[aria-pressed=true]').innerText();
    assert.equal(await selected(),'Страница 2');
    assert.ok(await button('Отменить изменение').isDisabled());
    await click('Вертикальный');
    assert.equal(await selected(),'Страница 2');
    assert.deepEqual((await api('state')).layout, original);
    assert.deepEqual(await api('history'), publications);
    assert.deepEqual(errors,[]);
    console.log('PASS: offline draft and page selection survive restart without publication');
    const library = await api('library');
    await click('Виджеты');
    await click('+ Создать виджет');
    await click('Подпись');
    const name = () => page.getByLabel('Название виджета');
    await name().fill('Не закончен');
    await page.close();
    await stop();
    await start();
    page = await open();
    assert.equal(await name().inputValue(),'Не закончен');
    assert.equal(await page.getByRole('treeitem').count(),1);
    assert.ok(await page.getByTitle('Отменить (Ctrl+Z)').isDisabled());
    assert.deepEqual(await api('library'), library);
    await click('← Назад');
    await click('Отбросить');
    await click('Закрыть');
    let replay;
    await page.routeWebSocket('**/api/draft', socket => {
      const server = socket.connectToServer();
      socket.onMessage(message => {
        if (message.startsWith('{') && JSON.parse(message).type==='save') replay = () => server.send(message);
        server.send(message);
      });
    });
    await page.reload();
    await click('Виджеты');
    await click('Закрыть');
    assert.deepEqual(errors,[]);
    console.log('PASS: close flushes unfinished widget, discard clears it, library untouched');
    const viewer = await open();
    const take = viewer.getByRole('button',{name:'Редактировать здесь'});
    await take.waitFor();
    assert.equal(await viewer.getByRole('button',{name:'Добавить страницу'}).evaluate(b=>!!b.closest('[inert]') || b.disabled),true);
    const time = page.getByText(/^Сохранён в \d\d:\d\d$/);
    const before = await time.textContent();
    // Hold a real writer lock on the disposable profile, without changing any records.
    const lock = new (require('node:sqlite').DatabaseSync)(join(dir,'profile.db'));
    try {
      lock.exec('BEGIN IMMEDIATE');
      await take.click();
      await page.getByText('Не удалось сохранить черновик').waitFor({timeout:15000});
      await viewer.getByText('Прежняя вкладка не смогла сохранить черновик').waitFor();
      assert.equal(await time.textContent(),before);
    } finally { lock.close(); }
    await click('Добавить страницу');
    await take.click();
    await button('Редактировать здесь').waitFor();
    const previous = page;
    page = viewer;
    await take.waitFor({state:'hidden'});
    assert.equal(await selected(),'Страница 3');
    await click('Добавить страницу');
    await previous.locator('.page-option[aria-pressed=true]').filter({hasText:'Страница 4'}).waitFor();
    replay();
    await previous.getByText('Не удалось сохранить черновик').waitFor();
    const checkLate = await open();
    await checkLate.locator('.page-option[aria-pressed=true]').filter({hasText:'Страница 4'}).waitFor();
    await checkLate.close();
    console.log('PASS: owner flushes edits before handing off, previous tab follows changes');
    page.once('dialog', dialog => dialog.dismiss());
    await click('Сбросить черновик');
    assert.equal(await selected(),'Страница 4');
    page.once('dialog', dialog => dialog.accept());
    await click('Сбросить черновик');
    assert.equal(await selected(),'Обзор');
    await page.keyboard.press('Control+z');
    assert.equal(await selected(),'Страница 4');
    assert.deepEqual(await api('library'),library);
    assert.deepEqual(await api('history'),publications);
    console.log('PASS: reset requires confirmation and is one undo');
    await previous.close();
    await page.close();
    // Seed a historical publication. The second image will only be used by the builder.
    async function upload(file,color) {
      const {revision} = await api('library');
      const {resources} = await api('resources?name='+file+'&revision='+revision,
        '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle fill="'+color+'" r="8"/></svg>');
      return resources.find(r=>r.name===file).id;
    }
    const old = await upload('old.svg','red');
    const fresh = await upload('fresh.svg','green');
    const snapshot = structuredClone(original);
    const widget = {id:'test',name:'Знак',width:240,height:120,layers:[
      {id:'image',kind:'image',resource:old,x:0,y:0,w:80,h:40,color:'#ffffff',open:[]},
    ]};
    snapshot.dashboards.portrait.pages[0].cards = [
      {id:'test',widget,metric:'widget',label:'Знак',bar:false,color:'#ffffff'},
    ];
    let {version} = await api('publish',snapshot);
    ({version} = await api('publish',{...original,version}));
    page = await open();
    await click('История');
    await button('В черновик').nth(1).click();
    const art = '.preview image[href^="blob:"]';
    await page.locator(art).waitFor();
    await click('Виджеты');
    await click('+ Создать виджет');
    await click('Иконка');
    await page.getByLabel('Файл изображения').selectOption(fresh);
    await page.close();
    for (const id of [old,fresh]) await api('resources/remove',{id,revision:(await api('library')).revision});
    for (let i=0;i<10;i++) ({version} = await api('publish',{...original,version}));
    await stop();
    await start();
    page = await open();
    await page.locator('.widget-canvas-sheet image[href^="blob:"]').waitFor();
    await click('← Назад');
    await click('Отбросить');
    await click('Закрыть');
    await page.locator(art).waitFor();
    assert.deepEqual(errors,[]);
    console.log('PASS: both drafts keep their resources beyond the last ten publications');
  } finally {
    await browser?.close();
    await stop();
    await cleanProfile(dir);
  }
}
check().catch(e => { console.error(e); process.exitCode = 1; });
