const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');

module.exports = async function checkDelivery(url, send, published, connectOldPanel) {
  const browser = await chromium.launch({channel:'chrome', headless:true});
  try {
    const page = await browser.newPage({viewport:{width:1440,height:900}});
    page.setDefaultTimeout(5000);
    await page.goto(url);
    const summary = page.locator('summary').filter({hasText:'Синхронизировано'});
    await summary.click();
    const details = page.locator('details').filter({hasText:'Применено на телефоне'});
    const label = page.locator('.inspector input[type=text]').first();
    await label.fill('В публикации');
    const {promise,resolve} = Promise.withResolvers();
    const received = Promise.withResolvers();
    await page.route('**/api/publish',async route=>{
      const response = await route.fetch();
      received.resolve();
      await promise;
      await route.fulfill({response});
    });
    await page.getByRole('button',{name:'Применить',exact:true}).click();
    await received.promise;
    await label.fill('Следующая правка');
    resolve();
    await details.getByText('#6',{exact:true}).waitFor();
    assert.equal((await published()).dashboards.portrait.pages[0].cards[0].label,'В публикации');
    send({type:'progress',version:6,files:1,totalFiles:3,bytes:1048576,totalBytes:2097152});
    await details.getByText(/1 из 3/).waitFor();
    await details.getByText(/1 из 2 МБ/).waitFor();
    send({type:'failed',version:6,reason:'space',retry:0});
    await details.getByText(/места/).waitFor();
    const retried = page.waitForResponse(r=>r.url().endsWith('/api/retry-delivery'));
    await details.getByRole('button',{name:'Повторить'}).click();
    assert.equal((await retried).status(),200);
    send({type:'saved',version:6});
    await details.getByText(/Ожидание применения/).first().waitFor();
    assert.equal(await summary.count(),0);
    send({type:'visibility',version:6,visible:true,cards:[]});
    await summary.waitFor();
    assert.equal(await label.inputValue(),'Следующая правка');
    await page.getByText('Есть неопубликованные изменения',{exact:true}).waitFor();
    await connectOldPanel();
    await details.getByText('Требуется обновление APK').waitFor();
    const [checked] = await Promise.all([
      page.waitForResponse(r=>r.url().endsWith('/api/retry-delivery')),
      details.getByRole('button',{name:'Повторить'}).click(),
    ]);
    assert.equal(checked.status(),426);
    await page.getByText('Обновите APK Phone Board до версии 0.9',{exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:'Применить',exact:true}).isDisabled(),true);
    console.log('PASS: delayed publication response, progress, retry and independent draft');
  } finally { await browser.close(); }
};
