const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const { editorProfile } = require('./test-profile.cjs');
const { join } = require('node:path');
const { readFile, unlink, writeFile, readdir } = require('node:fs/promises');
const { execFileSync } = require('node:child_process');

// Use an independent ZIP reader to keep valid checksums on incompatible archives.
function modify(path,operation) {
  execFileSync('pwsh',['-NoProfile','-Command',`
    $ErrorActionPreference='Stop'
    $zip=[IO.Compression.ZipFile]::Open($env:TEST_ARCHIVE,'Update')
    try {
      $manifest=$zip.GetEntry('manifest.json')
      $reader=[IO.StreamReader]::new($manifest.Open())
      $content=$reader.ReadToEnd()
      $reader.Dispose()
      $item=$zip.Entries | Where-Object FullName -Like 'resources/*.svg'
      ${operation}
    } finally { $zip.Dispose() }
  `],{windowsHide:true,env:{...process.env,TEST_ARCHIVE:path}});
}

async function check() {
  const source = await editorProfile(), target = await editorProfile();
  const files = [];
  let browser;
  try {
    const url = await source.start();
    const receiver = await target.start();
    async function api(base, path, data) {
      const response = await fetch(base.origin+'/api/'+path, {
        headers:{Authorization:'Bearer '+base.hash.slice(1),'Content-Type':'application/json'},
        method:data ? 'POST':'GET', body:Buffer.isBuffer(data) ? data : JSON.stringify(data)
      });
      if (!response.ok) throw Error(path+' '+await response.text());
      return response.json();
    }
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle r="12"/></svg>');
    await api(url,'resources?revision=0&name=star.svg',svg);
    const font = await readFile(join(process.env.WINDIR,'Fonts','arial.ttf'));
    const library = await api(url,'resources?revision=1&name=title.ttf',font);
    await api(url,'resources?revision=2&name=unused.svg',Buffer.from(svg.toString().replace('12','10')));
    await api(receiver,'resources?revision=0&name=star.svg',Buffer.from(svg.toString().replace('12','8')));
    const layer = {id:'logo',kind:'icon',color:'#ffffff',x:0,y:0,w:64,h:64,open:[],resource:library.resources[0].id};
    const widget = {id:'clock',name:'Звезда',width:240,height:100,layers:[layer,
      {id:'title',kind:'text',text:'Пример',color:'#abcdef',x:65,y:0,w:150,h:70,open:['color'],resource:library.resources[1].id}]};
    const card = {id:'wide-1',label:'Звезда',metric:'widget',bar:false,color:'#ffffff',widget,
      overrides:{'title:color':'#ff9900'}};
    const jump = {id:'jump',metric:'navigation.button',label:'Далее',bar:false,color:'#ffffff',
      navigation:{action:'page',targetPageId:'landscape',icon:'none',size:'small'}};
    const portrait = {rotation:{enabled:true,interactionPauseSeconds:90},pages:[
      {id:'start',name:'Начало',cards:[card,jump],rotation:{included:true,durationSeconds:99}},
      {id:'landscape',name:'Финиш',cards:[]}
    ]};
    await api(url,'panel-settings',{...(await api(url,'state')).panelSettings.values,orientation:'reverseLandscape',brightness:37});
    await api(url,'usb/settings',{autoOpen:false,wake:false});
    await api(url,'windows',{autostart:true,openEditor:true,sleepOnLock:false,wakeOnUnlock:false});
    await api(url,'editor-settings',{showGrid:false,snap:true});
    await api(url,'publish',{version:1,monitoring:{minutes:23},dashboards:{portrait,landscape:{pages:[{id:'wide',name:'Другой',cards:[{...card,id:'second-star'}]}]}}});
    const changed = {...widget,width:300};
    await api(url,'library',{...await api(url,'library'),widgets:[changed,{...widget,id:'unused',name:'Лишний'}]});
    browser = await chromium.launch({channel:'chrome',headless:true});
    const page = await browser.newPage({viewport:{width:1440,height:900}});
    page.setDefaultTimeout(5000);
    const click = name => page.getByRole('button',{name,exact:true}).click();
    async function download(name,description) {
      const [file] = await Promise.all([page.waitForEvent('download'),click(name)]);
      assert.match(file.suggestedFilename(),/\.phoneboard$/);
      const path = join(source.dir,files.length+'-'+file.suggestedFilename());
      files.push(path);
      await file.saveAs(path);
      const bytes = await readFile(path);
      assert.equal(bytes.toString('ascii',0,2),'PK');
      assert(bytes.includes(Buffer.from('"description":"'+description+'"')),description);
      for (const excluded of ['Лишний','Страница 3','unused.svg',url.hash.slice(1),source.dir,'paired','history','devices','original','certificate','shortcut','adbPath'])
        assert(!bytes.includes(Buffer.from(excluded)),excluded);
      return path;
    }
    await page.goto(url.href);
    const preview = page.locator('.preview svg[aria-label^="Звезда"]');
    async function appearance() {
      await preview.locator('image').waitFor();
      await preview.locator('text[font-family][fill="#ff9900"]').waitFor();
      return preview.screenshot();
    }
    const original = await appearance();
    await click('Добавить страницу');
    await click('Пакеты');
    const single = await download('Экспортировать виджет','Виджет «Звезда»');
    const dashboard = await download('Экспортировать дашборд','Вертикальный дашборд · Начало, Финиш');
    for (const file of [single,dashboard]) {
      const bytes = await readFile(file);
      for (const key of ['Другой','monitoring']) assert(!bytes.includes(Buffer.from(key)),key);
    }
    const exportConfig = 'Экспортировать конфигурацию';
    const full = await download(exportConfig,'Конфигурация · Макет и настройки');
    assert((await readFile(full)).includes(Buffer.from('Другой')));
    const group = name=>page.getByRole('group',{name:name+' конфигурации'});
    const section = (name,key)=>group(name).getByLabel(key,{exact:true});
    const exp = key=>section('Экспорт',key);
    const imp = key=>section('Импорт',key);
    await exp('Настройки').uncheck();
    const layoutOnly = await download(exportConfig,'Конфигурация · Макет');
    await exp('Макет').uncheck();
    assert(await page.getByRole('button',{name:exportConfig}).isDisabled());
    await exp('Настройки').check();
    const settingsOnly = await download(exportConfig,'Конфигурация · Настройки');
    assert(!(await readFile(settingsOnly)).includes(Buffer.from('resources/')));
    assert(!(await readFile(layoutOnly)).includes(Buffer.from('reverseLandscape')));
    const before = (await api(receiver,'state')).layout;
    await page.goto(receiver.href);
    const initial = await api(receiver,'library');
    const input = page.getByLabel('Открыть пакет');
    async function openPackage(file) {
      await click('Пакеты');
      await input.setInputFiles(file);
    }
    const invalid = join(source.dir,'invalid.phoneboard');
    files.push(invalid);
    const bytes = await readFile(full);
    for (const operation of [
      null,
      '$item.Delete()',
      `$manifest.Delete()
       $writer=[IO.StreamWriter]::new($zip.CreateEntry('manifest.json').Open())
       $writer.Write($content.Replace('"brightness":37','"brightness":0'))
       $writer.Dispose()`,
      '$item.Delete(); $zip.CreateEntry("../outside.svg")',
      `$writer=[IO.StreamWriter]::new($zip.CreateEntry('manifest.json').Open())
       $writer.Write($content)
       $writer.Dispose()`,
      `$manifest.Delete()
       $writer=[IO.StreamWriter]::new($zip.CreateEntry('manifest.json').Open())
       $writer.Write($content.Replace('"version":1','"version":99'))
       $writer.Dispose()`
    ]) {
      await writeFile(invalid,operation ? bytes : bytes.subarray(0,100));
      if (operation) modify(invalid,operation);
      await openPackage(invalid);
      const alert = page.locator('dialog [role=alert]');
      await alert.waitFor({timeout:2500});
      if (operation?.includes('99')) assert.match(await alert.innerText(),/Версия/);
      await click('Закрыть');
    }
    await openPackage(full);
    await page.getByText('Виджет · Звезда · добавить',{exact:true}).waitFor();
    assert.equal(await page.getByText('Виджет · Звезда · уже есть',{exact:true}).count(),0);
    await click('Отмена');
    assert.deepEqual(await api(receiver,'library'),initial);
    assert.deepEqual((await api(receiver,'state')).layout,before);
    assert.deepEqual(await readdir(join(target.dir,'resources')),[initial.resources[0].id]);
    assert.deepEqual((await readdir(target.dir)).sort(),['profile.db','resources']);
    console.log('PASS: cancellation, corruption, missing file, unsafe path and unsupported version');
    await openPackage(single);
    await page.locator('dialog strong, dialog [role=alert]').first().waitFor();
    assert.deepEqual(await page.locator('dialog [role=alert]').allTextContents(),[]);
    await click('Импортировать');
    await page.getByRole('dialog').waitFor({state:'hidden'});
    const result = await api(receiver,'library');
    assert.deepEqual(result.widgets.map(w=>w.layers),[widget.layers]);
    assert.deepEqual(result.resources[0],initial.resources[0]);
    assert.equal(result.resources.find(r=>r.id===layer.resource).name,'star (2).svg');
    assert.equal(result.widgets[0].width,300);
    console.log('PASS: widget package between two profiles');
    const logo = join(target.dir,'resources',layer.resource);
    await writeFile(logo,'broken');
    await openPackage(dashboard);
    await page.locator('dialog [role=alert]').waitFor({timeout:2500});
    await click('Закрыть');
    assert.deepEqual(await api(receiver,'library'),result);
    assert.equal(await readFile(logo,'utf8'),'broken');
    await openPackage(full);
    await group('Импорт').waitFor();
    assert(await imp('Макет').isDisabled());
    assert(await imp('Настройки').isChecked());
    await page.getByText(/Ресурс в профиле повреждён/).waitFor();
    await click('Импортировать');
    await page.getByRole('dialog').waitFor({state:'hidden'});
    assert.equal((await api(receiver,'state')).panelSettings.values.brightness,37);
    assert.deepEqual(await api(receiver,'library'),result);
    assert.equal(await readFile(logo,'utf8'),'broken');
    await writeFile(logo,svg);
    await click('Добавить карточку');
    await page.getByRole('dialog').getByText('Звезда',{exact:true}).click();
    await preview.locator('image').waitFor();
    await openPackage(dashboard);
    await page.getByText(/Звезда → Звезда \(2\)/).waitFor();
    await click('Импортировать');
    assert((await appearance()).equals(original),'published and imported previews must match');
    assert.deepEqual((await api(receiver,'state')).layout,before);
    await click('Применить');
    await page.getByText('Есть неопубликованные изменения').waitFor({state:'hidden'});
    const published = (await api(receiver,'state')).layout;
    assert.deepEqual(published.dashboards.landscape,before.dashboards.landscape);
    const imported = published.dashboards.portrait;
    assert.deepEqual(imported.rotation,portrait.rotation);
    const [first,last] = imported.pages;
    assert.equal(first.cards[1].navigation.targetPageId,last.id);
    assert.deepEqual(first.cards[0].overrides,card.overrides);
    assert.equal(first.cards[0].widget.width,240);
    assert.equal(first.cards[0].widget.name,'Звезда (2)');
    console.log('PASS: published dashboard, conflicts, links and draft isolation');
    const final = await api(receiver,'library');
    for (const file of [single,dashboard]) {
      await openPackage(file);
      await click('Импортировать');
      await page.getByRole('dialog').waitFor({state:'hidden'});
      assert.deepEqual(await api(receiver,'library'),final);
    }
    console.log('PASS: repeat imports reuse existing materials');
    const history = await api(receiver,'history');
    await click('Добавить страницу');
    const selected = ()=>page.locator('.page-option').last().innerText();
    const unsaved = await selected();
    await openPackage(settingsOnly);
    assert(await imp('Макет').isDisabled());
    await click('Импортировать');
    await page.getByRole('dialog').waitFor({state:'hidden'});
    const received = await api(receiver,'state');
    assert.equal(received.panelSettings.values.orientation,'reverseLandscape');
    assert.equal(received.usbSettings.autoOpen,false);
    assert.equal(received.windows.autostart,false);
    assert.equal(received.windows.openEditor,true);
    assert.equal(received.editorSettings.showGrid,false);
    assert.equal(received.paired,false);
    assert.deepEqual(received.layout,published);
    assert.deepEqual(await api(receiver,'library'),final);
    assert.equal(await selected(),unsaved);
    async function accept() {
      await click('Импортировать');
      await page.getByRole('dialog').waitFor({state:'hidden'});
      assert.deepEqual(await api(receiver,'history'),history);
      assert.deepEqual((await api(receiver,'state')).layout,published);
    }
    await openPackage(full);
    await imp('Макет').uncheck();
    await imp('Настройки').uncheck();
    assert(await page.getByRole('button',{name:'Импортировать'}).isDisabled());
    await imp('Настройки').check();
    await page.getByLabel('Разрешить включение автозапуска Windows').check();
    await accept();
    assert.equal(await selected(),unsaved);
    assert((await readdir(target.dir)).includes('Phone Board.lnk'));
    await api(receiver,'panel-settings',{...received.panelSettings.values,orientation:'portrait'});
    await openPackage(layoutOnly);
    assert(await imp('Настройки').isDisabled());
    await download('Сохранить текущую конфигурацию','Конфигурация · Макет и настройки');
    await accept();
    assert((await appearance()).equals(original));
    assert.equal((await api(receiver,'state')).panelSettings.values.orientation,'portrait');
    await click('Добавить страницу');
    await openPackage(full);
    await imp('Настройки').uncheck();
    await accept();
    assert((await appearance()).equals(original));
    assert.equal((await api(receiver,'state')).panelSettings.values.orientation,'portrait');
    await click('Добавить страницу');
    await openPackage(full);
    await accept();
    assert.equal((await api(receiver,'state')).panelSettings.values.orientation,'reverseLandscape');
    assert((await appearance()).equals(original));
    await click('Применить');
    await page.getByText('Есть неопубликованные изменения').waitFor({state:'hidden'});
    const transferred = (await api(receiver,'state')).layout;
    assert.equal(transferred.monitoring.minutes,23);
    const wide = transferred.dashboards.landscape.pages[0];
    assert.equal(wide.name,'Другой');
    assert.deepEqual(wide.cards[0].widget,transferred.dashboards.portrait.pages[0].cards[0].widget);
    assert.deepEqual(wide.cards[0].overrides,card.overrides);
    assert.equal(transferred.dashboards.portrait.pages.length,2);
    assert.equal((await api(receiver,'history')).length,history.length+1);
    console.log('PASS: all five configuration transfers, separate consent, publication and history');
    async function render(base) {
      const panel = await browser.newPage({viewport:{width:420,height:860}});
      panel.setDefaultTimeout(5000);
      await panel.route('http://panel.test/**',async route=>{
        const path = new URL(route.request().url()).pathname.slice(1);
        if (path.startsWith('resources/')) {
          const response = await fetch(base.origin+'/api/'+path,{headers:{Authorization:'Bearer '+base.hash.slice(1)}});
          return route.fulfill({status:response.status,contentType:response.headers.get('content-type'),
            body:Buffer.from(await response.arrayBuffer())});
        }
        if (['app.js','app.css','index.html'].includes(path))
          return route.fulfill({path:join(__dirname,'../web/dist/panel',path)});
        return route.abort();
      });
      await panel.addInitScript(()=>{window.PhoneBoard={postMessage(){}};});
      await panel.goto('http://panel.test/index.html');
      await panel.evaluate(()=>window.postMessage(JSON.stringify({type:'foreground'}),'*'));
      await panel.evaluate(layout=>window.postMessage(JSON.stringify({type:'layout',layout}),'*'),
        (await api(base,'state')).layout);
      const shape = panel.locator('svg[aria-label^="Звезда"]');
      await shape.locator('text[font-family][fill="#ff9900"]').waitFor();
      await shape.locator('image').waitFor();
      const screenshot = await shape.screenshot();
      await panel.getByText('Далее',{exact:true}).click();
      await shape.waitFor({state:'hidden'});
      await panel.close();
      return screenshot;
    }
    assert((await render(url)).equals(await render(receiver)));
    console.log('PASS: packaged panel renders identical widgets and follows the page link');
  } finally {
    await browser?.close();
    for (const file of files) await unlink(file).catch(()=>{});
    await unlink(join(source.dir,'Phone Board.lnk')).catch(()=>{});
    await unlink(join(target.dir,'Phone Board.lnk')).catch(()=>{});
    await source.clean();
    await target.clean();
  }
}
check().catch(error=>{console.error(error);process.exitCode=1;});
