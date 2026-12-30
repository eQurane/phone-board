// Run with a local playwright-core and installed Chrome. See README for the offline setup.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { mkdtemp, unlink, rmdir } = require('node:fs/promises');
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
  } finally {
    await browser?.close();
    if (agent.exitCode === null && agent.pid) {
      const closed = once(agent,'close');
      agent.stdin.end();
      await closed;
    }
    await unlink(join(dir,'profile.db')).catch(()=>{});
    await rmdir(dir);
  }
}
check().catch(e => { console.error(e); process.exitCode = 1; });
