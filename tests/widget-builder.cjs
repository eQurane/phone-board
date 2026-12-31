// Run with a local playwright-core and installed Chrome. See README for the offline setup.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { mkdtemp } = require('node:fs/promises');
const { cleanProfile } = require('./test-profile.cjs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createInterface } = require('node:readline');

async function check() {
  const dir = await mkdtemp(join(tmpdir(), 'phoneboard-builder-'));
  const exe = process.env.PHONEBOARD_EXE || join(__dirname, '../target/x86_64-pc-windows-gnullvm/release/phoneboard.exe');
  const agent = spawn(exe, ['--headless', '--no-adb', '--exit-on-eof'], {
    windowsHide: true, env: {...process.env, PHONEBOARD_TEST_PROFILE:dir, PHONEBOX_TEST_PROFILE:dir},
    stdio:['pipe','pipe','inherit'],
  });
  let browser;
  try {
    const output = createInterface({input:agent.stdout});
    const url = await Promise.race([
      once(output,'line').then(([line]) => new URL(line)),
      once(agent,'exit').then(() => { throw Error('Agent startup failed'); }),
    ]);
    output.close();
    browser = await chromium.launch({channel:'chrome', headless:true});
    const page = await browser.newPage({viewport:{width:1440,height:900}});
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const writes = [];
    page.on('request', req => {
      if (req.method() !== 'GET') writes.push(new URL(req.url()).pathname);
    });
    const button = name => page.getByRole('button',{name, exact:true});
    const press = key => page.keyboard.press(key);
    await page.goto(url.href);
    await button('Виджеты').click();
    await button('+ Создать виджет').click();
    await button('Подпись').click();
    const layers = page.getByRole('treeitem');
    const canvas = page.getByLabel('Рабочая область виджета');
    const x = page.getByRole('spinbutton',{name:'X',exact:true});
    const initialX = Number(await x.inputValue());
    await button('100%').click();
    const drag = async (target,dx,dy) => {
      const box = await target.boundingBox();
      const start = {x:box.x + box.width/2,y:box.y + box.height/2};
      await page.mouse.move(start.x,start.y);
      await page.mouse.down();
      await page.mouse.move(start.x+dx,start.y+dy,{steps:10});
      await page.mouse.up();
    };
    const sheet = canvas.locator('.widget-canvas-sheet');
    const beforePan = await sheet.boundingBox();
    await button('Подпись').focus();
    await page.mouse.move(beforePan.x + 275, beforePan.y + 160);
    await page.keyboard.down('Space');
    await page.mouse.down();
    await page.mouse.move(beforePan.x + 305, beforePan.y + 175, {steps: 5});
    await page.mouse.up();
    await page.keyboard.up('Space');
    const afterPan = await sheet.boundingBox();
    assert.equal(afterPan.x, beforePan.x + 30);
    assert.equal(afterPan.y, beforePan.y + 15);
    assert.equal(await layers.count(), 1);
    const cursor = {x: afterPan.x + 270, y: afterPan.y + 160};
    await page.mouse.move(cursor.x, cursor.y);
    await page.mouse.wheel(0, -120);
    await page.waitForFunction(width => document.querySelector('.widget-canvas-sheet').getBoundingClientRect().width > width,
      afterPan.width);
    const zoomed = await sheet.boundingBox();
    assert.ok(Math.abs(zoomed.x + zoomed.width * (cursor.x - afterPan.x) / afterPan.width - cursor.x) < 1);
    assert.ok(Math.abs(zoomed.y + zoomed.height * (cursor.y - afterPan.y) / afterPan.height - cursor.y) < 1);
    await button('100%').click();
    const centered = await sheet.boundingBox();
    await page.mouse.move(centered.x + 270, centered.y + 160);
    await page.keyboard.down('Alt');
    assert.equal(await canvas.locator('.widget-canvas-distance').count(), 4);
    await page.keyboard.up('Alt');
    assert.equal(await canvas.locator('.widget-canvas-distance').count(), 0);
    assert.equal(await canvas.locator('rect[data-widget-handle]').count(), 8);
    const width = page.getByRole('spinbutton',{name:'Ширина',exact:true});
    const height = page.getByRole('spinbutton',{name:'Высота',exact:true});
    const beforeResize = {width: Number(await width.inputValue()), height: Number(await height.inputValue())};
    await drag(canvas.locator('[data-widget-handle="se"]'), 31, 14);
    assert.equal(Number(await width.inputValue()), beforeResize.width + 31);
    assert.equal(Number(await height.inputValue()), beforeResize.height + 14);
    await press('Control+z');
    assert.equal(Number(await width.inputValue()), beforeResize.width);
    assert.equal(Number(await height.inputValue()), beforeResize.height);
    const text = canvas.getByText('Текст',{exact:true});
    await drag(text,30,20);
    assert.equal(Number(await x.inputValue()),initialX+30);
    await press('Control+z');
    assert.equal(Number(await x.inputValue()),initialX);
    await press('Shift+ArrowRight');
    await press('ArrowRight');
    assert.equal(Number(await x.inputValue()),initialX+11);
    await page.keyboard.down('Alt');
    await drag(text,40,30);
    await page.keyboard.up('Alt');
    assert.equal(await layers.count(),2);
    await press('Control+z');
    assert.equal(await layers.count(),1);
    page.once('dialog',dialog=>dialog.accept('Метка'));
    await press('F2');
    await button('Заблокировать Метка').click();
    await press('Delete');
    assert.equal(await layers.count(),1);
    await button('Разблокировать Метка').click();
    await button('Скрыть Метка').click();
    assert.equal(await text.count(),0);
    await button('Показать Метка').click();
    assert.equal(await text.count(),1);
    await press('Control+d');
    assert.equal(await layers.count(), 2);
    await press('Control+z');
    assert.equal(await layers.count(), 1);
    await press('Control+y');
    assert.equal(await layers.count(), 2);
    await layers.first().click();
    await layers.last().click({modifiers:['Shift']});
    await press('Control+g');
    assert.equal(await layers.count(),3);
    await press('Control+Shift+g');
    assert.equal(await layers.count(),2);
    await press('Delete');
    assert.equal(await layers.count(),0);
    await button('Горизонтальный контейнер').click();
    await page.getByLabel('Интервал, px').fill('12');
    await page.getByLabel('Перенос',{exact:true}).check();
    await press('Control+z');
    assert.equal(await page.getByLabel('Перенос',{exact:true}).isChecked(),false);
    await press('Control+y');
    assert.equal(await page.getByLabel('Перенос',{exact:true}).isChecked(),true);
    await page.getByLabel('Масштабирование виджета').selectOption('responsive');
    await press('Control+z');
    assert.equal(await page.getByLabel('Масштабирование виджета').inputValue(),'fit');
    await press('Control+y');
    assert.equal(await page.getByLabel('Масштабирование виджета').inputValue(),'responsive');
    await button('Значение').first().click();
    await page.getByRole('combobox',{name:'Источник'}).selectOption('gpu');
    await button('Значение').first().click();
    await page.getByRole('combobox',{name:'Источник'}).selectOption('gpu.temp');
    const tree = page.getByRole('tree');
    const row = tree.getByRole('button',{name:'Горизонтальный контейнер',exact:true});
    const readings = tree.getByRole('button',{name:'Значение',exact:true});
    await readings.first().dragTo(row);
    await readings.first().dragTo(row);
    assert.equal(await tree.getByRole('group').getByRole('treeitem').count(),2);
    for (const mode of ['fit','stretch']) {
      await page.getByLabel('Масштабирование виджета').selectOption(mode);
      await button('Предпросмотр').click();
      const shapes = page.locator('figure svg[viewBox]');
      assert.equal(await shapes.count(),2);
      for (const shape of await shapes.all()) {
        assert.equal(await shape.getAttribute('viewBox'),'0 0 360 200');
        assert.equal(await shape.getAttribute('preserveAspectRatio'),mode==='fit'?'xMidYMid meet':'none');
      }
      await button('Закрыть предпросмотр').click();
    }
    await page.getByLabel('Масштабирование виджета').selectOption('responsive');
    await button('Предпросмотр').click();
    const preview = page.getByRole('dialog',{name:'Предпросмотр виджета'});
    await preview.getByLabel('Данные предпросмотра').selectOption('manual');
    assert.equal(await preview.locator('figure').count(),2);
    assert.deepEqual(await preview.locator('figure svg[viewBox]').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('viewBox'))),
      ['0 0 240 240','0 0 480 160']);
    for (const figure of await preview.locator('figure').all()) {
      assert.match(await figure.textContent(), /95,0 %/);
      assert.match(await figure.textContent(), /85,0 °C/);
    }
    await preview.getByLabel('Данные предпросмотра').selectOption('none');
    assert.doesNotMatch(await preview.textContent(), /95,0|85,0/);
    await button('Закрыть предпросмотр').click();
    await button('← Назад').click();
    await button('Продолжить работу').click();
    await button('← Назад').click();
    await button('Отбросить').click();
    assert.deepEqual(errors, []);
    assert.deepEqual(writes, []);
    await button('+ Создать виджет').click();
    await page.getByLabel('Название виджета').fill('GPU 25');
    await button('Кольцо').click();
    await press('Control+c');
    await press('Control+v');
    assert.equal(await layers.count(),2);
    await press('Delete');
    assert.equal(await layers.count(),1);
    await press('Escape');
    await page.getByRole('dialog',{name:'Выход из конструктора'}).getByRole('button',{name:'Сохранить'}).click();
    const saved = page.getByText('GPU 25',{exact:true});
    await saved.click();
    await press('Control+d');
    await press('Control+s');
    await saved.waitFor();
    assert.deepEqual(writes, ['/api/library','/api/library']);
    await saved.click();
    assert.equal(await layers.count(),2);
    assert.deepEqual(errors, []);
    console.log('PASS: widget constructor');
    await button('← Назад').click();
    await button('Ресурсы').click();
    const fonts = join(process.env.WINDIR,'Fonts');
    const files = page.getByLabel('Загрузить ресурсы');
    await files.setInputFiles([join(fonts,'arial.ttf'),join(fonts,'consola.ttf')]);
    await page.getByText('consola.ttf',{exact:true}).waitFor();
    await files.setInputFiles({name:'logo.svg',mimeType:'image/svg+xml',
      buffer:Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="50" height="50"><rect width="50" height="50" fill="red"/></svg>')});
    await page.getByText('logo.svg',{exact:true}).waitFor();
    await files.setInputFiles({name:'logo.svg',mimeType:'image/svg+xml',
      buffer:Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="50" height="50"><circle r="25" fill="blue"/></svg>')});
    await page.getByText('logo.svg',{exact:true}).nth(1).waitFor();
    for (const format of ['png','jpeg','webp']) {
      const encoded = await page.evaluate(type => {
        const bitmap = document.createElement('canvas');
        bitmap.width = bitmap.height = 8;
        bitmap.getContext('2d').fillRect(0,0,8,8);
        return bitmap.toDataURL('image/'+type).split(',')[1];
      },format);
      await files.setInputFiles({name:'test.'+format,mimeType:'image/'+format,buffer:Buffer.from(encoded,'base64')});
      await page.getByText('test.'+format,{exact:true}).waitFor();
    }
    if (process.env.PHONEBOARD_TEST_OTF) {
      await files.setInputFiles(process.env.PHONEBOARD_TEST_OTF);
      await page.getByText(/\.otf$/i).first().waitFor();
    }
    await page.waitForFunction(()=>Array.from(document.images).filter(img=>img.naturalWidth>0).length>=4);
    await button('К виджетам').click();
    await button('+ Создать виджет').click();
    await page.getByLabel('Название виджета').fill('С логотипом');
    await button('Подпись').click();
    await page.getByRole('combobox',{name:'Шрифт',exact:true}).selectOption({label:'arial.ttf'});
    await button('Иконка').click();
    const logos = page.getByLabel('Файл изображения').locator('option').filter({hasText:'logo.svg'});
    assert.equal(new Set(await logos.allTextContents()).size,2);
    await page.getByLabel('Файл изображения').selectOption({label:await logos.first().textContent()});
    await canvas.locator('image[href^="blob:"]').waitFor();
    await page.waitForFunction(()=>Array.from(document.fonts).some(f=>f.family.startsWith('PB') && f.status==='loaded'));
    await button('Сохранить').click();
    const art = page.getByRole('article').filter({hasText:'С логотипом'}).first();
    await art.getByText('Дублировать').click();
    await page.getByText('Копия · С логотипом').waitFor();
    await page.reload();
    await button('Виджеты').click();
    await button('Ресурсы').click();
    const remove = button('Удалить arial.ttf');
    await remove.click();
    const confirm = button('Заменить и удалить');
    assert.ok(await confirm.isDisabled());
    assert.equal(await files.count(),0);
    assert.equal(await page.getByRole('listitem').filter({hasText:'С логотипом'}).count(),2);
    await button('Отмена').click();
    await remove.click();
    await page.getByLabel('Заменить на').selectOption({label:'consola.ttf'});
    await confirm.click();
    await remove.waitFor({state:'detached'});
    await button('К виджетам').click();
    await art.getByText('Изменить').click();
    await page.getByRole('tree').getByText('Текст',{exact:true}).click();
    assert.equal(await page.getByRole('combobox',{name:'Шрифт',exact:true}).locator('option:checked').textContent(),'consola.ttf');
    assert.deepEqual(errors, []);
    console.log('PASS: resource gallery, rendering, cancellation and replacement');
    await button('← Назад').click();
    await page.reload();
    await button('Виджеты').click();
    await page.getByLabel('Раздел',{exact:true}).selectOption('ready');
    const original = page.getByRole('article').filter({hasText:'Медиаплеер'}).first();
    await original.getByText('Создать на основе').click();
    await page.getByLabel('Название виджета').fill('Мой плеер');
    await page.locator('.widget-palette').getByText('Кнопка',{exact:true}).click();
    await page.getByRole('combobox',{name:'Действие',exact:true}).selectOption('volumeUp');
    const step = page.getByLabel('Шаг, %');
    assert.equal(await step.inputValue(),'5');
    await step.fill('100');
    await page.getByRole('combobox',{name:'Выход звука'}).selectOption('app');
    await page.getByLabel('Имя EXE').fill('player.exe');
    const count = writes.length;
    await button('Предпросмотр').click();
    for (const mode of ['live','manual','none']) {
      await preview.getByLabel('Данные предпросмотра').selectOption(mode);
      if (mode === 'manual') {
        await preview.getByLabel('Название трека').fill('Тест плеера');
        assert.equal(await preview.getByText('Тест плеера',{exact:true}).count(),2);
      }
      await preview.getByText('Громче',{exact:true}).first().click({force:true});
      assert.equal(writes.length,count);
    }
    await button('Закрыть предпросмотр').click();
    await button('Сохранить').click();
    await page.getByText('Мой плеер',{exact:true}).first().waitFor();
    await page.getByLabel('Раздел',{exact:true}).selectOption('ready');
    await original.getByText('Создать на основе').click();
    assert.equal(await layers.count(),8);
    assert.deepEqual(errors,[]);
    console.log('PASS: editable player copy and read-only widget controls in three preview modes');
    await button('← Назад').click();
    // Keep GPU readings deterministic even on a PC without a temperature sensor.
    await page.route('**/api/state*', async route => {
      const response = await route.fetch();
      const state = await response.json();
      Object.assign(state.metrics.values, {
        'gpu.model': {value:'Test GPU',unit:''},
        'gpu.temp': {value:state.layout.monitoring?.rules['gpu.temp']?.mode === 'off' ? null : 56,unit:'°C'},
        gpu: {value:45,unit:'%',series:[[0,20],[1000,45]]},
      });
      await route.fulfill({response,json:state});
    });
    await page.reload();
    await require('./widget-publication.cjs')(page, async (stage, display) => {
      const temperature = stage === 'original' || stage === 'restored' ? '56,0 °C' : 'Нет датчика';
      await display.getByText('Test GPU',{exact:true}).waitFor();
      await display.getByText(temperature,{exact:true}).waitFor();
      const minutes = stage === 'original' || stage === 'restored' ? 15 : 1;
      await display.locator('title').filter({hasText:'График за ' + minutes + ' мин'}).waitFor({state:'attached'});
    });
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    if (agent.exitCode === null && agent.pid) {
      const closed = once(agent,'close');
      agent.stdin.end();
      await closed;
    }
    await cleanProfile(dir);
  }
}
check().catch(e => { console.error(e); process.exitCode = 1; });
