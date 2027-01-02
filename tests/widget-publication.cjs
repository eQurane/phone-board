const assert = require('node:assert/strict');

// Exercise the editor and the running agent. The USB run can inspect the phone at each milestone.
module.exports = async function checkPublication(page, inspect) {
  const button = name => page.getByRole('button', { name, exact:true });
  const click = name => button(name).click();
  const library = page.getByRole('dialog', {name:'Библиотека виджетов'});
  const instrument = library.getByText('Прибор GPU', {exact:true});
  const display = page.locator('.preview svg[aria-label="Прибор GPU"]');
  const color = page.locator('.inspector').getByLabel('Цвет',{exact:true});
  const publish = async () => {
    const response = page.waitForResponse(r => r.url().endsWith('/api/publish'));
    await click('Применить');
    assert.equal((await response).status(),200);
    await page.getByText('Есть неопубликованные изменения').waitFor({state:'hidden'});
  };
  async function add(kind,source,{x,y,w,h}) {
    await library.locator('.widget-palette').getByText(kind,{exact:true}).click();
    await library.getByRole('combobox',{name:'Источник'}).selectOption(source);
    for (const [name,value] of Object.entries({X:x,Y:y,Ширина:w,Высота:h})) {
      await library.getByRole('spinbutton',{name,exact:true}).fill(String(value));
    }
  }
  await click('Горизонтальный');
  await click('Телефон');
  await click('Экран');
  await page.getByLabel('Поворот телефона').selectOption('landscape');
  await page.getByRole('dialog').getByRole('button',{name:'Закрыть'}).click();
  await click('Виджеты');
  await click('+ Создать виджет');
  await page.getByLabel('Название виджета').fill('Прибор GPU');
  await add('Значение','gpu.model',{x:12,y:8,w:336,h:34});
  await library.getByLabel('Размер шрифта').fill('15');
  await add('Кольцо','gpu',{x:12,y:54,w:124,h:124});
  await library.getByTitle('Настраивать в карточке · Цвет').check();
  await add('Значение','gpu.temp',{x:154,y:54,w:198,h:44});
  await library.getByLabel('Нет данных').fill('Нет датчика');
  await add('График истории','gpu',{x:154,y:112,w:184,h:64});
  await click('Сохранить');
  await instrument.waitFor();
  await click('Закрыть');
  for (const width of [92,65]) {
    await click('Добавить страницу');
    await click('Добавить карточку');
    await instrument.click();
    await page.locator('.preview').getByRole('combobox',{name:'Размещение'}).selectOption('free');
    await page.getByLabel('Ширина, %',{exact:true}).fill(String(width));
    await page.keyboard.press('Tab');
  }
  await color.fill('#ff9900');
  await publish();
  await inspect('original',display);
  await display.locator('circle[stroke="#ff9900"]').first().waitFor();
  assert.equal(await display.locator('title').textContent(),'График за 15 мин');
  await click('Сбор данных');
  await page.getByLabel('Окно графиков, мин').fill('1');
  await page.getByLabel('Температура GPU — режим сбора').selectOption('off');
  await click('В черновик');
  await display.getByText('Нет датчика').waitFor();
  // Live series still span the published window while the new setting is a draft.
  assert.equal(await display.locator('title').textContent(),'График за 15 мин');
  await click('Виджеты');
  await instrument.click();
  await library.getByText('Затронуто карточек · 2').waitFor();
  await library.getByRole('tree').getByText('Кольцо',{exact:true}).click();
  await library.getByLabel('Цвет',{exact:true}).fill('#cc77ff');
  await click('Сохранить');
  await instrument.waitFor();
  await click('Закрыть');
  assert.equal(await color.inputValue(),'#ff9900');
  await page.getByLabel('Дашборд',{exact:true}).getByRole('button',{name:'Страница 2',exact:true}).click();
  assert.equal(await color.inputValue(),'#cc77ff');
  await publish();
  await inspect('changed',display);
  await click('История');
  const history = page.getByRole('dialog',{name:'История публикаций'});
  await history.getByRole('button',{name:'В черновик'}).nth(1).click();
  await history.waitFor({state:'hidden'});
  assert.equal(await color.inputValue(),'#87e9c7');
  await inspect('draft',display);
  await publish();
  await inspect('restored',display);
  await click('Виджеты');
  await instrument.click();
  await library.getByRole('tree').getByText('Кольцо',{exact:true}).click();
  assert.equal(await library.getByLabel('Цвет',{exact:true}).inputValue(),'#cc77ff');
  console.log('PASS: two GPU cards, independent color, missing temperature and publication restore');
};
