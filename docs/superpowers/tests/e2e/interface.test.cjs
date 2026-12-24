const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { env, launch, close, shot, openUi, names, select, tool, toast, download } = require('./harness.cjs');

before(async () => { await launch(); await openUi('/feed'); });
after(close);

test('pasted URLs are added and bad entries reported', async () => {
  await tool('paste');
  await env.ui.locator('#urlListInput').fill(env.site.origin + '/img/rings.png\njavascript:alert(1)');
  await shot('paste-dialog');
  await env.ui.locator('#urlListAdd').click();
  await toast('1 image added. 1 entry ignored');
  assert.ok((await names()).includes('rings.png'));
});

test('selected tabs are scanned together', async () => {
  const other = await env.context.newPage();
  await other.goto(env.site.origin + '/second');
  await env.ui.evaluate(async () => {
    const tabs = await chrome.tabs.query({ currentWindow: true });
    const find = part => tabs.find(tab => (tab.url || '').includes(part));
    await chrome.tabs.highlight({ tabs: [find('/feed').index, find('/second').index] });
  });
  await tool('tabs');
  await toast('added');
  const entry = await env.ui.evaluate(() => ImageBatch.state.allImages.find(image => image.url.endsWith('second-tab.png')));
  assert.equal(entry.pageTitle, 'Second');
  await other.close();
});

test('preview: arrow keys, selection and copying a PNG', async () => {
  await openUi('/gallery');
  await env.context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await env.ui.bringToFront();
  await env.ui.evaluate(() => document.dispatchEvent(new CustomEvent('imagebatch:preview', { detail: ImageBatch.getVisible()[0].url })));
  assert.match(await env.ui.locator('#previewInfo').innerText(), /^1 of 9 · 800 × 600 · PNG/);
  await shot('preview');
  await env.ui.keyboard.press('ArrowRight');
  assert.match(await env.ui.locator('#previewInfo').innerText(), /^2 of/);
  await env.ui.locator('#previewSelect').click();
  assert.equal(await env.ui.evaluate(() => ImageBatch.state.selectedUrls.size), 1);
  await env.ui.locator('#previewCopy').click();
  await toast('Image copied');
  const copied = await env.ui.evaluate(async () => { const [item] = await navigator.clipboard.read(); return (await createImageBitmap(await item.getType('image/png'))).width; });
  assert.equal(copied, 500);
  await env.ui.locator('#previewClose').click();
});

test('Google search asks once before sending the address', async () => {
  const opened = [];
  await env.context.route('https://www.google.com/**', route => { opened.push(route.request().url()); route.fulfill({ body: 'stub' }); });
  const search = () => env.ui.evaluate(() => [...document.querySelectorAll('.imgContainer[imgsrc$="large.png"] .imgAction')].find(b => b.textContent === chrome.i18n.getMessage('searchsimilarimgs')).click());
  await search();
  assert.equal(await env.ui.locator('#searchConsent').isVisible(), true);
  assert.equal(opened.length, 0);
  await env.ui.locator('#searchConsentCancel').click();
  await search();
  const tab = env.context.waitForEvent('page');
  await env.ui.locator('#searchConsentAccept').click();
  await (await tab).waitForLoadState();
  assert.equal(opened.length, 1);
  await (await tab).close().catch(() => {});
});

test('manifest exports CSV and JSON', async () => {
  await env.ui.bringToFront();
  await select(['large.png', 'rings.png']);
  for (const format of ['csv', 'json']) {
    await tool(format);
    await toast('images.' + format);
    const saved = path.join(env.files, 'images.' + format);
    await env.ui.waitForTimeout(300);
    const text = fs.readFileSync(saved, 'utf8');
    if (format === 'json') {
      const row = JSON.parse(text).find(entry => entry.filename === 'large.png');
      assert.deepEqual([row.alt, row.width, row.pageTitle], ['Orange sunset', 800, 'Gallery / Test']);
      assert.ok(row.bytes > 0);
    } else assert.equal(text.trim().split('\r\n').length, 3);
  }
});

test('presets, live file name, themes and settings import', async () => {
  await env.ui.locator('#downloadButton .download-button__right-part').click();
  await env.ui.locator('#saveFileAs').selectOption('CUSTOM_NAME');
  await env.ui.locator('#saveFileName').fill('{alt}');
  assert.match(await env.ui.locator('#filenamePreview').innerText(), /Orange sunset\.png$/);
  await env.ui.locator('#maxSize').selectOption('1080');
  await env.ui.locator('#presetName').fill('Shop');
  await env.ui.locator('#presetSave').click();
  await shot('download-menu');
  await env.ui.locator('#maxSize').selectOption('0');
  await env.ui.locator('#presetSelect').selectOption('');
  await env.ui.locator('#presetSelect').selectOption('Shop');
  assert.equal(await env.ui.locator('#maxSize').inputValue(), '1080');
  await env.ui.evaluate(() => { document.getElementById('downloadButton').click(); document.getElementById('showPrefs').click(); });
  await env.ui.locator('#themeSelect').selectOption('light');
  assert.equal(await env.ui.evaluate(() => document.documentElement.dataset.theme), 'light');
  await shot('prefs-light');
  await env.page.bringToFront();
  await env.ui.locator('#settingsFile').setInputFiles({ name: 's.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ imgdl_quality: 55, imgdl_history: ['x'], imgdl_twocols: 'bad' })) });
  await env.ui.waitForFunction(() => globalThis.ImageBatch && ImageBatch.state.downloadOptions.quality === 55);
  assert.equal(await env.ui.evaluate(() => document.documentElement.dataset.theme), 'light', 'theme survives a reload');
  assert.equal(await env.ui.evaluate(() => chrome.storage.local.get('imgdl_twocols').then(v => v.imgdl_twocols)), undefined);
  await env.ui.waitForFunction(() => document.querySelectorAll('.imgContainer').length > 0);
  await shot('grid-light');
});

test('narrow side panel: header controls and menus stay on screen', async () => {
  await env.page.bringToFront();
  await openUi('/gallery', '?view=sidePanel');
  for (const width of [320, 360, 420]) {
    await env.ui.setViewportSize({ width, height: 640 });
    // Real clicks, because hover styles affect where the menu opens.
    for (const [button, menu] of [['.download-button__right-part', '#downloadMenu'], ['#toolsMenuHost .menu-trigger', '#toolsMenuHost .selectMenu']]) {
      await env.ui.locator(button).click();
      const box = await env.ui.locator(menu).boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= width, menu + ' at ' + width + ': ' + JSON.stringify(box));
      await env.ui.locator(button).click();
    }
    for (const control of ['#selectalla', '#showPrefs', '#sortTab', '#downloadButton']) {
      const box = await env.ui.locator(control).boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= width, control + ' at ' + width);
    }
  }
});

test('popup width: every menu fits and the download menu does not scroll sideways', async () => {
  await openUi('/gallery');
  await env.ui.setViewportSize({ width: 500, height: 600 });
  const menus = await env.ui.locator('.filters .menu-trigger:visible').count();
  assert.equal(menus, 6);
  for (let i = 0; i < menus; i++) {
    await env.ui.locator('.filters .menu-trigger:visible').nth(i).click();
    const box = await env.ui.locator('.filters .selectMenu.--active').boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= 500, 'menu ' + i + ': ' + JSON.stringify(box));
    if (i === 4) await shot('popup-tools');
    await env.ui.keyboard.press('Escape');
  }
  await env.ui.locator('.download-button__right-part').click();
  const widths = await env.ui.locator('#downloadMenu').evaluate(menu => {
    const edge = menu.getBoundingClientRect().right;
    return { inner: menu.scrollWidth, outer: menu.clientWidth, right: edge, cut: [...menu.querySelectorAll('select, input, label, button')].filter(e => e.checkVisibility() && e.getBoundingClientRect().right > edge).map(e => e.id || e.textContent) };
  });
  assert.ok(widths.inner <= widths.outer && widths.right <= 500, JSON.stringify(widths));
  assert.deepEqual(widths.cut, []);
  await env.ui.locator('#metadata').scrollIntoViewIfNeeded();
  await shot('popup-download');
});

test('no script errors were logged by the UI', () => assert.deepEqual(env.errors, []));
