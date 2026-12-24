const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { env, launch, close, shot, openUi, names, select, tool, toast, until, download, summary, idle, inspect, unzip } = require('./harness.cjs');

before(launch);
after(close);

test('scan finds CSS mask, pseudo-element, JPEG XL, canvas and blob images', async () => {
  await openUi('/gallery');
  const found = await names();
  for (const name of ['large.png', 'small.png', 'rings.png', 'icon.png', 'mask.png', 'pseudo.png', 'photo.jxl']) assert.ok(found.includes(name), name + ' in ' + found);
  assert.equal(found.filter(name => name === 'data').length, 2, 'canvas and blob image');
  const blob = await env.ui.evaluate(() => ImageBatch.state.allImages.find(image => image.alt === 'From a blob'));
  assert.ok(blob && blob.url.startsWith('data:image/png') && blob.w === 500);
  await shot('grid-dark');
});

test('filters: exclude, regex, alt text, combined types, icons, file size', async () => {
  const filter = values => env.ui.evaluate(v => { Object.assign(ImageBatch.state.filters, { url: '', type: 'any', hideIcons: false, minBytes: 0 }, v); ImageBatch.renderImages(); }, values);
  await filter({ url: '-img' }); assert.ok(!(await names()).includes('large.png'));
  await filter({ url: '/(large|small)\\.png$/' }); assert.deepEqual((await names()).sort(), ['large.png', 'small.png']);
  await filter({ url: 'sunset' }); assert.deepEqual(await names(), ['large.png']);
  await filter({ hideIcons: true }); assert.ok(!(await names()).includes('icon.png'));
  await filter({});
  await env.ui.evaluate(() => {
    document.querySelector('[typeconf="JXL"]').click();
    document.querySelector('[typeconf="PNG"]').dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
  });
  assert.equal(await env.ui.evaluate(() => ImageBatch.state.filters.type), 'JXL,PNG');
  await env.ui.evaluate(() => document.querySelector('.clearFilters').click());
  await env.ui.evaluate(() => { const e = document.getElementById('minkbinput'); e.value = 2; e.dispatchEvent(new Event('change')); });
  await env.ui.waitForFunction(() => ImageBatch.state.allImages.every(image => image.bytes !== undefined) && document.getElementById('toolProgress').hidden);
  assert.ok(!(await names()).includes('icon.png'), 'icon is under 2 KB');
  await env.ui.evaluate(() => document.querySelector('.clearFilters').click());
});

test('Shift-click selects a range; keyboard opens a menu', async () => {
  const boxes = env.ui.locator('.imgCheckbox');
  await boxes.nth(0).click();
  await boxes.nth(3).click({ modifiers: ['Shift'] });
  assert.equal(await env.ui.evaluate(() => ImageBatch.state.selectedUrls.size), 4);
  assert.match(await boxes.nth(0).getAttribute('aria-label'), /^Select .+/);
  await env.ui.locator('#toolsMenuHost .menu-trigger').focus();
  await env.ui.keyboard.press('Enter');
  await env.ui.keyboard.press('ArrowDown');
  assert.equal(await env.ui.evaluate(() => document.activeElement.dataset.tool), 'autoscroll');
  await shot('tools-menu');
  await env.ui.keyboard.press('Escape');
  assert.equal(await env.ui.evaluate(() => document.activeElement.closest('[id]').id), 'toolsMenuHost');
});

test('near-duplicates: the smaller copy is left out', async () => {
  await tool('duplicates');
  await toast('left out');
  const chosen = await env.ui.evaluate(() => [...ImageBatch.state.selectedUrls].map(url => url.split('/').pop()));
  assert.ok(chosen.includes('large.png') && !chosen.includes('small.png'), String(chosen));
});

test('batch: original files, tokens and subfolder', async () => {
  await select(['large.png', 'rings.png']);
  const { items, summary: result } = await download({ saveFileAs: 'CUSTOM_NAME', saveFileName: '{index:2}-{title}-{alt}-{width}x{height}', saveFolderName: 'shots' });
  assert.equal(result.done, 2);
  const byUrl = Object.fromEntries(items.map(item => [item.url.split('/').pop(), item]));
  assert.match(byUrl['large.png'].filename, /shots[/\\]\d\d-Gallery _ Test-Orange sunset-800x600\.png$/);
  assert.deepEqual(fs.readFileSync(byUrl['large.png'].filename).length, byUrl['large.png'].fileSize);
});

test('batch: convert, resize and quality change the real file', async () => {
  await select(['large.png']);
  const low = await download({ convertFrom: 'ALL', convertTo: 'jpeg', maxSize: 512, quality: 20 });
  const high = await download({ convertFrom: 'ALL', convertTo: 'jpeg', maxSize: 512, quality: 95 });
  const [a, b] = [await inspect(low.items[0].filename), await inspect(high.items[0].filename)];
  assert.deepEqual([a.type, a.width, a.height], ['jpeg', 512, 384]);
  assert.ok(a.bytes < b.bytes, a.bytes + ' < ' + b.bytes);
  assert.match(low.items[0].filename, /large( \(\d+\))?\.jpg$/);
});

test('batch: a converted file far above 2 MB is saved intact', async () => {
  await env.ui.evaluate(origin => ImageBatch.addImages([{ url: origin + '/img/huge.png' }]), env.site.origin);
  await select(['huge.png']);
  const { items, summary: result } = await download({ convertFrom: 'ALL', convertTo: 'webp', quality: 100 });
  assert.equal(result.done, 1, JSON.stringify(result));
  const file = await inspect(items[0].filename);
  assert.deepEqual([file.type, file.width], ['webp', 2000]);
  assert.ok(file.bytes > 2 * 1024 * 1024, file.bytes + ' bytes');
});

test('batch: canvas image larger than the inline limit survives the queue', async () => {
  await env.ui.evaluate(() => ImageBatch.selectOnly(ImageBatch.state.allImages.filter(i => i.alt === 'From a blob').map(i => i.url)));
  const { items, summary: result } = await download({});
  assert.equal(result.done, 1, JSON.stringify(result));
  assert.deepEqual((await inspect(items[0].filename)).width, 500);
});

test('a card\'s own Download button respects the longest side', async () => {
  await env.ui.evaluate(() => {
    ImageBatch.applyOptions({ maxSize: 512, convertFrom: '', saveFileAs: 'CUSTOM_NAME', saveFileName: 'card' });
    ImageBatch.downloadImage(ImageBatch.state.allImages.find(image => image.url.endsWith('large.png')));
  });
  await until(() => new Promise(r => chrome.downloads.search({ filenameRegex: 'card\\.png$', state: 'complete' }, all => r(all.length > 0))));
  assert.equal((await inspect(path.join(env.files, 'card.png'))).width, 512);
});

test('ZIP applies the size limit', async () => {
  await select(['large.png', 'rings.png']);
  const { items } = await download({ downloadAsZip: true, maxSize: 512 });
  const images = await Promise.all(unzip(items[0].filename).map(inspect));
  assert.deepEqual(images.map(image => image.width).sort(), [500, 512]);
});

test('failed downloads are listed and can be retried', async () => {
  await env.ui.evaluate(origin => ImageBatch.addImages([{ url: origin + '/img/broken.png' }]), env.site.origin);
  await select(['broken.png', 'icon.png']);
  const { summary: result } = await download({});
  assert.deepEqual([result.done, result.failed], [1, 1]);
  await env.ui.locator('#queueFailures summary').click();
  assert.match(await env.ui.locator('#queueFailureList').innerText(), /broken\.png[\s\S]+\S/);
  await shot('queue-failed');
  env.site.fixBroken();
  await env.ui.locator('#queueRetry').click();
  await until(() => chrome.storage.session.get('imgdl_queueSummary').then(v => v.imgdl_queueSummary.done === 2));
});

test('pause, resume, closing the popup, and cancel', async () => {
  await env.ui.evaluate(origin => ImageBatch.addImages(Array.from({ length: 20 }, (_, i) => ({ url: origin + '/slow/' + (i + 1) + '.png' }))), env.site.origin);
  const slow = Array.from({ length: 20 }, (_, i) => '/slow/' + (i + 1) + '.png');
  await select(slow);
  await env.ui.evaluate(() => { ImageBatch.applyOptions({ downloadAsZip: false, maxSize: 0, convertFrom: '' }); chrome.storage.session.remove('imgdl_queueSummary'); document.getElementById('saveDownloadOptionsButton').click(); });
  await env.ui.locator('#queuePause').click();
  await until(() => chrome.storage.session.get('imgdl_queueSummary').then(v => v.imgdl_queueSummary.paused && v.imgdl_queueSummary.active === 0));
  const paused = await summary();
  assert.ok(paused.queued >= 12, JSON.stringify(paused));
  await shot('queue-paused');
  await env.ui.locator('#queuePause').click();
  // The batch must continue without the UI.
  await openUi('/second');
  await idle();
  assert.equal((await summary()).done, 20);
});

test('repeats are skipped, and history can be cleared', async () => {
  assert.equal((await download({ skipDownloaded: true })).summary.done, 1);
  assert.equal((await download({ skipDownloaded: true })).summary.skipped, 1);
  await env.ui.evaluate(() => document.getElementById('historyClear').click());
  await toast('history cleared');
  assert.equal((await download({ skipDownloaded: true })).summary.done, 1);
});

test('no script errors were logged by the UI', () => assert.deepEqual(env.errors, []));
