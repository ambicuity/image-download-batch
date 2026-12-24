// End-to-end tests for finding, filtering and describing images.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { env, launch, close, shot, openUi, names, select, tool, toast, until, download } = require('./harness.cjs');

before(() => launch());
after(close);
const selected = () => env.ui.evaluate(() => [...ImageBatch.state.selectedUrls].map(url => url.split('/').pop()).sort());

test('live updates add new images, and stop when switched off', async () => {
  await openUi('/live');
  const add = name => env.page.evaluate(file => { const image = new Image(); image.src = '/img/' + file; document.querySelector('main').append(image); }, name);
  await tool('live');
  await toast('Live updates are on');
  assert.equal(await env.ui.locator('#liveBadge').isVisible(), true);
  await add('blue.png');
  await until(() => ImageBatch.getVisible().some(image => image.url.endsWith('blue.png')));
  await tool('live');
  await toast('Live updates are off');
  await add('green.png');
  await new Promise(resolve => setTimeout(resolve, 1200));
  assert.deepEqual((await names()).sort(), ['blue.png', 'red.png']);
});

test('images clicked on the page are selected; the page itself does not react', async () => {
  await openUi('/album', '?view=sidePanel');
  await tool('pick');
  await toast('Click images on the page');
  await env.page.bringToFront();
  await env.page.locator('a[href="/album/2"] img').click();
  await env.page.locator('a[href="/album/3"] img').click();
  await until(() => ImageBatch.state.selectedUrls.size === 2);
  assert.deepEqual(await selected(), ['2.png', '3.png']);
  await shot('pick', env.page);
  await env.page.locator('a[href="/album/3"] img').click();
  await until(() => ImageBatch.state.selectedUrls.size === 1);
  assert.match(env.page.url(), /\/album$/, 'links are not followed while picking');
  await env.page.keyboard.press('Escape');
  await env.page.locator('a[href="/album/2"] img').click();
  await env.page.waitForURL(/\/album\/2$/);
});

test('picks wait until the popup is opened again', async () => {
  await openUi('/colors');
  const tabId = await env.ui.evaluate(() => ImageBatch.state.tabId);
  await env.ui.evaluate(({ id, url, page }) => chrome.storage.session.set({ imgdl_picks: { tabId: id, pageUrl: page, urls: [url] } }), { id: tabId, url: env.site.origin + '/img/blue.png', page: env.site.origin + '/colors' });
  await openUi('/colors');
  await until(() => ImageBatch.state.selectedUrls.size === 1);
  assert.deepEqual(await selected(), ['blue.png']);
});

test('gallery links: linked pages are read, account and foreign links are not', async () => {
  await env.context.addCookies([{ name: 'session', value: 'secret', url: 'http://localhost' }]);
  await openUi('/album');
  await tool('gallery');
  await toast('found on 4 pages. 1 page could not be read');
  const found = await names();
  assert.deepEqual([101, 102, 103, 104].filter(n => !found.includes(n + '.png')), []);
  assert.equal(await env.ui.evaluate(() => ImageBatch.state.allImages.find(i => i.url.endsWith('101.png')).alt), 'Photo 1');
  assert.equal(env.site.requests.includes('/account/logout'), false);
  assert.equal(env.site.requests.some(url => url.includes('elete')), false, 'encoded action words are recognised');
  assert.deepEqual(env.site.foreignCookies, [''], 'a redirect to another site carries no sign-in');
});

test('next pages are followed once each', async () => {
  await openUi('/album');
  await tool('next');
  await toast('2 new images found on 2 pages');
  assert.deepEqual((await names()).filter(name => /red|blue/.test(name)).sort(), ['blue.png', 'red.png']);
});

test('a page change while a tool works does not touch the new page', async () => {
  await openUi('/colors');
  await tool('duplicates');
  await env.ui.evaluate(() => ImageBatch.rescan());
  await toast('page changed in the meantime');
  assert.equal(await env.ui.evaluate(() => ImageBatch.state.selectedUrls.size), 0);
});

test('colour filter shows matching images and Clear removes it', async () => {
  await openUi('/colors');
  const swatch = color => env.ui.evaluate(value => document.querySelector('[data-color="' + value + '"]').click(), color);
  await swatch('blue');
  await until(() => ImageBatch.getVisible().length === 1);
  assert.deepEqual(await names(), ['blue.png']);
  assert.equal(await env.ui.locator('[data-color="blue"]').getAttribute('aria-pressed'), 'true');
  await env.ui.locator('.clearFilters').click();
  assert.equal((await names()).length, 3);
  assert.equal(await env.ui.locator('[data-color="blue"]').getAttribute('aria-pressed'), 'false');
});

test('website rules: only the gallery, with thumbnails replaced by full images', async () => {
  await openUi('/shop');
  assert.equal((await names()).length, 3);
  await tool('rules');
  await env.ui.locator('#ruleInclude').fill('section..photos');
  await env.ui.locator('#ruleSave').click();
  assert.match(await env.ui.locator('#ruleError').innerText(), /not a valid CSS selector/);
  await env.ui.locator('#ruleInclude').fill('.photos');
  await env.ui.locator('#ruleFind').fill('_thumb(?=\\.)');
  await shot('site-rule');
  await env.ui.locator('#ruleSave').click();
  await until(() => ImageBatch.state.allImages.length === 2 && ImageBatch.getVisible().length === 2);
  assert.deepEqual((await names()).sort(), ['blue.png', 'red.png']);
  await tool('rules');
  assert.equal(await env.ui.locator('#ruleInclude').inputValue(), '.photos');
  await env.ui.locator('#ruleDelete').click();
  await until(() => ImageBatch.state.allImages.length === 3);
});

test('3,000 images: few cards at first, more on scrolling, all selectable', async () => {
  await openUi('/many');
  const cards = () => env.ui.locator('.imgContainer').count();
  assert.equal((await names()).length, 3000);
  assert.ok(await cards() <= 120, 'cards: ' + await cards());
  const time = await env.ui.evaluate(() => { const start = performance.now(); ImageBatch.renderImages(); document.body.offsetHeight; return performance.now() - start; });
  assert.ok(time < 150, 'redraw took ' + Math.round(time) + ' ms');
  const before = await cards();
  await env.ui.evaluate(() => { [...document.querySelectorAll('.imgContainer')].pop().scrollIntoView(); });
  await env.ui.waitForFunction(count => document.querySelectorAll('.imgContainer').length > count, before);
  await env.ui.evaluate(() => document.getElementById('selectalla').click());
  assert.equal(await env.ui.evaluate(() => ImageBatch.getUrls().length), 3000);
  assert.equal(await env.ui.evaluate(() => ImageBatch.state.selectedUrls.size), 3000);
});

// Test browsers have no language model. This stand-in checks what it is given.
const fakeModel = () => {
  let clones = 0;
  const session = {
    clone: async () => { clones++; return { ...session, destroy: () => { clones--; } }; },
    destroy() { globalThis.modelLeak = clones; },
    async prompt([{ content: [question, picture] }], { responseConstraint, signal }) {
      if (globalThis.slowModel) await new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
      const bitmap = await createImageBitmap(picture.value);
      if (picture.value.type !== 'image/jpeg' || Math.max(bitmap.width, bitmap.height) > 768) throw new Error('unexpected picture');
      const context = new OffscreenCanvas(1, 1).getContext('2d');
      context.drawImage(bitmap, 0, 0, 1, 1);
      const [red, , blue] = context.getImageData(0, 0, 1, 1).data;
      const color = red > 150 ? 'red' : blue > 150 ? 'blue' : 'green';
      const has = name => Object.hasOwn(responseConstraint.properties, name);
      if (color === 'green' && has('group')) return 'I cannot do that.';
      if (has('name')) return JSON.stringify({ name: color + ' square', alt: 'A ' + color + ' square.', caption: 'Plain ' + color + '.' });
      if (has('group')) return JSON.stringify({ group: color === 'red' ? 'art' : 'nature' });
      if (has('text')) return JSON.stringify({ text: color === 'red' ? 'SALE\n<b>50%</b>' : '' });
      return JSON.stringify({ matches: question.value.includes(color) });
    }
  };
  Object.defineProperty(globalThis, 'LanguageModel', { configurable: true, value: {
    availability: async () => globalThis.modelState || 'available',
    create: async ({ monitor }) => { monitor({ addEventListener: (_, tell) => tell({ loaded: 0.5 }) }); return session; }
  } });
};

test('AI: descriptions become file names; groups, text and search work', async () => {
  await env.context.addInitScript(fakeModel);
  await openUi('/colors');
  await tool('ai-describe');
  await toast('3 images described');
  assert.equal(await env.ui.evaluate(() => ImageBatch.state.allImages.find(i => i.url.endsWith('red.png')).alt), 'A red square.');
  const { items } = await download({ saveFileAs: 'CUSTOM_NAME', saveFileName: '{ainame}' });
  assert.deepEqual(items.map(item => item.filename.split('/').pop()).sort(), ['blue square.png', 'green square.png', 'red square.png']);

  await tool('ai-group');
  await toast('2 images grouped by subject. Use {group} in file names. 1 image could not be read.');
  assert.deepEqual(await names(), ['red.png', 'blue.png', 'green.png']);

  await tool('ai-text');
  await env.ui.locator('#aiTextDialog').waitFor({ state: 'visible' });
  assert.match(await env.ui.locator('#aiTextOutput').inputValue(), /SALE\n<b>50%<\/b>$/);
  await env.ui.locator('#aiTextClose').click();

  await tool('ai-find');
  await env.ui.locator('#aiFindInput').fill('something blue');
  await shot('ai-find');
  await env.ui.locator('#aiFindStart').click();
  await toast('1 image found for "something blue"');
  assert.deepEqual(await names(), ['blue.png']);
  assert.equal(await env.ui.evaluate(() => modelLeak), 0);
});

test('AI: asks before the model download, can be stopped, and says when it is missing', async () => {
  await openUi('/colors');
  await env.ui.evaluate(() => { globalThis.modelState = 'downloadable'; });
  await tool('ai-describe');
  await env.ui.locator('#aiDownloadDialog').waitFor({ state: 'visible' });
  await env.ui.locator('#aiDownloadDialog button[value=""]').click();
  assert.equal(await env.ui.evaluate(() => ImageBatch.state.allImages.some(image => image.aiName)), false);
  await env.ui.evaluate(() => { globalThis.modelState = 'available'; globalThis.slowModel = true; });
  await tool('ai-describe');
  await env.ui.locator('#toolProgress button').click();
  await toast('Stopped early');
  await env.ui.evaluate(() => { globalThis.modelState = 'unavailable'; });
  await tool('ai-group');
  await toast('On-device AI is not available here');
});

test('no script errors were logged by the UI', () => assert.deepEqual(env.errors, []));
