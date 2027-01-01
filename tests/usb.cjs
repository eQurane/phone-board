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
    await profile.clean();
  }
}
check().catch(error=>{console.error(error); process.exitCode=1;});
