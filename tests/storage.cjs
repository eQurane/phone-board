const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const {join} = require('node:path');
const {chromium} = require('playwright-core');
const {editorProfile} = require('./test-profile.cjs');
const digest = bytes => require('node:crypto').createHash('sha256').update(bytes).digest('hex');

async function check(browser, action) {
  const profile = await editorProfile();
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const path = name => join(profile.dir,name);
  const button = name => page.getByRole('button',{name,exact:true});
  const click = name => button(name).click();
  const see = text => page.getByText(text,{exact:true}).first().waitFor();
  let url;
  async function api(route,body) {
    const response=await fetch(url.origin+'/api/'+route,{
      headers:{Authorization:'Bearer '+url.hash.slice(1),'Content-Type':'application/json'},
      method:body?'POST':'GET',body:Buffer.isBuffer(body)?body:JSON.stringify(body)
    });
    assert.ok(response.ok,route+' '+response.status);
    return response.json();
  }
  async function open(prepare) {
    url=await profile.start();
    if(prepare) await prepare(api);
    await page.goto(url.href);
    await click('Телефон');
    await see('ADB отключён');
  }
  async function restart() {
    await profile.stop();
    await open();
  }
  try {
    await open(action.prepare);
    await action({page,path,click,see,restart,profile,api});
    console.log('PASS',action.name);
  } finally {
    await profile.stop();
    await fs.unlink(path('Phone Board.lnk')).catch(()=>{});
    await page.close();
    await profile.clean();
  }
}

const svg=Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle r="12"/></svg>');
cache.prepare=reset.prepare=async api=>{
  await api('resources?revision=0&name=star.svg',svg);
  const state=await api('state');
  await api('panel-settings',{...state.panelSettings.values,brightness:27});
  await api('editor-settings',{showGrid:false,snap:false});
  await api('publish',{...state.layout,monitoring:{minutes:23}});
};

async function cache({path,click,see,restart,api}) {
  const temp = path('resources/upload.tmp');
  const resource = path('resources/'+(await api('library')).resources[0].id);
  await fs.writeFile(temp,'temporary');
  await click('Хранилище');
  await see(path('profile.db'));
  await see((await fs.stat(path('profile.db'))).size+' Б');
  await see('9 Б');
  await click('Очистить кеш и журналы');
  await see('Кеш и журналы очищены.');
  assert.deepEqual(await fs.readFile(resource),svg);
  await assert.rejects(fs.stat(temp),{code:'ENOENT'});
  await restart();
  await click('Хранилище');
  await see('Кеш и журналы 0 Б');
  assert.equal((await api('state')).panelSettings.values.brightness,27);
  assert.deepEqual(await fs.readFile(resource),svg);
  await assert.rejects(fs.stat(temp),{code:'ENOENT'});
}

async function reset({page,path,click,see,restart,api}) {
  const before=await api('state');
  const history=await api('history');
  const library=await api('library');
  assert.equal(before.layout.monitoring.minutes,23);
  await click('Поведение панели');
  const usb=page.getByLabel('Открывать при подключении USB');
  await usb.uncheck();
  await see('Сохранено на ПК');
  await click('Windows');
  const startup=page.getByLabel('Запускать при входе в Windows');
  const saved=page.waitForResponse(r=>r.url().endsWith('/api/windows'));
  await startup.click();
  assert.ok((await saved).ok());
  await fs.stat(path('Phone Board.lnk'));
  await click('Хранилище');
  page.once('dialog',dialog=>dialog.accept());
  await click('Сбросить настройки');
  await see('Настройки на ПК сброшены.');
  await restart();
  const after=await api('state');
  assert.equal(after.panelSettings.values.brightness,null);
  assert.deepEqual(after.editorSettings,{showGrid:true,snap:true});
  assert.deepEqual(after.layout,before.layout);
  assert.deepEqual(await api('history'),history);
  assert.deepEqual(await api('library'),library);
  await click('Поведение панели');
  assert.ok(await usb.isChecked());
  await click('Windows');
  assert.ok(!await startup.isChecked());
  await assert.rejects(fs.stat(path('Phone Board.lnk')),{code:'ENOENT'});
}

async function erase({page,path,click,see,restart,profile}) {
  const foreign=['backup.phoneboard','adb.exe','adbkey','install-mine.apk','PhoneBoard.exe'];
  const tools=path('platform-tools');
  await fs.mkdir(tools);
  const adb=path('platform-tools/adb.exe');
  const list=path('platform-tools/.phoneboard-files.json');
  const resource=path('resources/'+'b'.repeat(64)+'.png');
  await fs.mkdir(path('resources'),{recursive:true});
  const log=path('resources/upload.tmp');
  let lock;
  try {
    for(const file of foreign) await fs.writeFile(path(file),'keep');
    await fs.writeFile(adb,'downloaded');
    await fs.writeFile(list,JSON.stringify({'adb.exe':digest('downloaded')}));
    await fs.writeFile(resource,'asset');
    await fs.writeFile(log,'locked');
    await click('Хранилище');
    await click('Удалить все данные с ПК');
    await click('Отмена');
    await fs.stat(path('profile.db'));
    await fs.stat(resource);
    await click('Удалить все данные с ПК');
    const [download]=await Promise.all([page.waitForEvent('download'),click('Экспортировать конфигурацию')]);
    await download.saveAs(path('saved.phoneboard'));
    lock=require('node:child_process').spawn('pwsh',['-NoProfile','-Command',
      '$f=[IO.File]::OpenRead($env:TEST_FILE); Write-Output ready; [Console]::ReadLine(); $f.Dispose()'],
      {windowsHide:true,env:{...process.env,TEST_FILE:log}});
    await require('node:events').once(lock.stdout,'data');
    await click('Подтвердить удаление с ПК');
    await page.getByRole('alert').filter({hasText:log}).waitFor();
    await profile.stop();
    for(const file of [resource,adb,list,path('profile.db')]) await assert.rejects(fs.stat(file),{code:'ENOENT'});
    for(const file of foreign) assert.equal(await fs.readFile(path(file),'utf8'),'keep');
    assert.ok((await fs.stat(path('saved.phoneboard'))).size>0);
    await restart();
    await click('Хранилище');
    await see('6 Б');
  } finally {
    if(lock) {const closed=require('node:events').once(lock,'close');lock.stdin.end();await closed;}
    for(const file of [...foreign.map(path),path('saved.phoneboard'),adb,list]) await fs.unlink(file).catch(()=>{});
    await fs.rmdir(tools).catch(()=>{});
  }
}

async function replacedTools({page,path,click,profile,restart}) {
  const tools=path('platform-tools');
  const adb=join(tools,'adb.exe');
  const list=join(tools,'.phoneboard-files.json');
  await fs.mkdir(tools);
  try {
    await fs.writeFile(adb,'replacement');
    await fs.writeFile(list,JSON.stringify({'adb.exe':digest('downloaded')}));
    for(const reason of ['изменён','списка']) {
      await click('Хранилище');
      await click('Удалить все данные с ПК');
      await click('Подтвердить удаление с ПК');
      await page.getByRole('alert').filter({hasText:tools}).filter({hasText:reason}).waitFor();
      await profile.stop();
      assert.equal(await fs.readFile(adb,'utf8'),'replacement');
      if(reason==='изменён') {
        await fs.unlink(list);
        await restart();
      }
    }
  } finally {
    for(const file of [adb,list]) await fs.unlink(file).catch(()=>{});
    await fs.rmdir(tools);
  }
}

async function retryTools({page,path,click,profile,restart,see}) {
  const tools=path('platform-tools');
  const list=join(tools,'.phoneboard-files.json');
  const adb=join(tools,'adb.exe');
  const junction=join(tools,'linked');
  await fs.mkdir(tools);
  try {
    await fs.writeFile(adb,'downloaded');
    await fs.writeFile(list,JSON.stringify({'adb.exe':digest('downloaded')}));
    await fs.mkdir(path('resources'),{recursive:true});
    await fs.symlink(path('resources'),junction,'junction');
    async function remove() {
      await click('Хранилище');
      await click('Удалить все данные с ПК');
      await click('Подтвердить удаление с ПК');
    }
    await remove();
    await page.getByRole('alert').filter({hasText:junction}).waitFor();
    await profile.stop();
    await fs.stat(list);
    await fs.stat(adb);
    await fs.unlink(junction);
    await restart();
    await remove();
    await see('Данные Phone Board удалены. Агент завершает работу. Можно закрыть вкладку.');
    await assert.rejects(fs.stat(tools),{code:'ENOENT'});
  } finally {
    for(const file of [junction,adb,list]) await fs.unlink(file).catch(()=>{});
    await fs.rmdir(tools).catch(()=>{});
  }
}

(async()=>{
  const browser = await chromium.launch({channel:'chrome',headless:true});
  try {
    await check(browser,replacedTools);
    await check(browser,cache);
    await check(browser,reset);
    await check(browser,erase);
    await check(browser,retryTools);
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
