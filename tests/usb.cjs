const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { editorProfile } = require('./test-profile.cjs');

async function check() {
  const profile = await editorProfile();
  const browser = await chromium.launch({channel:'chrome',headless:true});
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    const button = name => page.getByRole('button',{name,exact:true});
    const auto = page.getByLabel('Открывать при подключении USB');
    const wake = page.getByLabel('Пробуждать и разблокировать');
    async function open() {
      const url = await profile.start();
      await page.goto(url.href);
      await button('Телефон').click();
      await page.getByText('ADB отключён',{exact:true}).waitFor();
      await button('Поведение панели').click();
    }
    await open();
    assert.equal(await auto.isChecked(),true);
    assert.equal(await wake.isChecked(),false);
    await auto.uncheck();
    await page.getByText('Сохранено на ПК',{exact:true}).waitFor();
    await wake.check();
    await wake.waitFor();
    await page.waitForFunction(()=>document.querySelectorAll('dialog input:checked:not(:disabled)').length===1);
    await profile.stop();
    await open();
    assert.equal(await auto.isChecked(),false);
    assert.equal(await wake.isChecked(),true);
    console.log('PASS: USB preferences survive restart without a phone');
    const {join}=require('node:path');
    const fs=require('node:fs/promises');
    const shortcut=join(profile.dir,'Phone Board.lnk');
    await button('Windows').click();
    const startup=page.getByLabel('Запускать при входе в Windows');
    const editor=page.getByLabel('Открывать редактор при автозапуске');
    const sleep=page.getByLabel('Гасить экран при блокировке Windows');
    const resume=page.getByLabel('Пробуждать при разблокировке Windows');
    for (const field of [startup,editor,sleep,resume]) assert.equal(await field.isChecked(),false);
    async function toggle(field) {
      const saved=page.waitForResponse(r=>r.url().endsWith('/api/windows'));
      await field.click();
      assert.ok((await saved).ok());
    }
    await toggle(startup);
    const {execFileSync}=require('node:child_process');
    const linkScript=command=>execFileSync('pwsh',['-NoProfile','-Command',
      '$ErrorActionPreference="Stop"; $link=(New-Object -ComObject WScript.Shell).CreateShortcut($env:TEST_LINK); '+command],
      {windowsHide:true,env:{...process.env,TEST_LINK:shortcut}});
    const inspect=()=>JSON.parse(linkScript('@($link.TargetPath,$link.Arguments) | ConvertTo-Json'));
    const expected=[require('node:path').resolve(process.env.PHONEBOARD_EXE ||
      join(__dirname,'../target/x86_64-pc-windows-gnullvm/release/phoneboard.exe')),'--autostart'];
    assert.deepEqual(inspect(),expected);
    await toggle(editor);
    await toggle(sleep);
    await profile.stop();
    linkScript('$link.TargetPath = "$env:SystemRoot\\notepad.exe"; $link.Save()');
    assert.notDeepEqual(inspect(),expected);
    await open();
    assert.deepEqual(inspect(),expected);
    await button('Windows').click();
    for (const field of [startup,editor,sleep]) assert.ok(await field.isChecked());
    assert.equal(await resume.isChecked(),false);
    const own=await fs.readFile(shortcut);
    linkScript('$link.Description="Foreign"; $link.Save()');
    const foreign=await fs.readFile(shortcut);
    await startup.click();
    await page.getByText(/Не удалось изменить Phone Board/).waitFor();
    assert.deepEqual(await fs.readFile(shortcut),foreign);
    await fs.writeFile(shortcut,own);
    await toggle(startup);
    await assert.rejects(fs.stat(shortcut),{code:'ENOENT'});
    console.log('PASS: Windows startup shortcut and independent lock settings');
    await button('Закрыть').click();
    let downloads = 0;
    let device = null;
    await page.route('**/api/state*',async route=>{
      const response = await route.fetch();
      const state = await response.json();
      state.usb = {missing:!device,device};
      state.adb = device ? 'USB подключён' : 'Совместимый ADB не найден';
      await route.fulfill({response,json:state});
    });
    await page.route('**/api/usb/tools',async route=>{
      downloads++;
      if (downloads === 2) {
        device = {serial:'AB123',transport:'7'};
        return route.fulfill({json:{}});
      }
      await route.fulfill({status:503,body:'Проверьте подключение к интернету.'});
    });
    await button('Телефон').click();
    await button('Не сейчас').click();
    await page.getByText(/ANDROID_HOME/).waitFor();
    assert.equal(downloads,0);
    await button('Вернуться к загрузке').click();
    await button('Принять условия и загрузить').click();
    await page.getByText('Проверьте подключение к интернету.').waitFor();
    assert.equal(downloads,1);
    await button('Принять условия и загрузить').click();
    await page.getByText('USB подключён',{exact:true}).waitFor();
    assert.equal(downloads,2);
    console.log('PASS: Platform Tools require consent and can be retried');
    let installed;
    await page.route('**/api/usb/apk?*',async route=>{
      installed = new URL(route.request().url()).searchParams;
      await route.fulfill({json:{}});
    });
    await button('Приложение').click();
    await page.getByText(/Если панель 0\.8.*обновите APK до 0\.9/).waitFor();
    const choose = () => page.locator('dialog input[type=file]').setInputFiles({
      name:'PhoneBoard.apk',mimeType:'application/vnd.android.package-archive',buffer:Buffer.from('fixture')
    });
    await choose();
    await button('Отмена').click();
    assert.equal(installed,undefined);
    await choose();
    device = {serial:'CD456',transport:'8'};
    await page.getByText(/CD456/).first().waitFor();
    assert.equal(await button('Подтвердить установку').count(),0);
    await choose();
    await button('Подтвердить установку').click();
    await page.getByText(/APK установлен/).waitFor();
    assert.deepEqual(Object.fromEntries(installed),device);
    device = {serial:'EF789',transport:'9'};
    await page.getByText(/EF789/).first().waitFor();
    assert.equal(await page.getByText(/APK установлен/).count(),0);
    console.log('PASS: APK confirmation belongs to the selected USB connection');
  } finally {
    await browser.close();
    await require('node:fs/promises').unlink(require('node:path').join(profile.dir,'Phone Board.lnk')).catch(()=>{});
    await profile.clean();
  }
}
check().catch(error=>{console.error(error); process.exitCode=1;});
