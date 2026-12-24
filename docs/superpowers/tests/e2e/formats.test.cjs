// End-to-end tests for file formats, stored information, exports and the save folder.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { env, launch, close, shot, openUi, select, tool, toast, until, download, inspect, unzip } = require('./harness.cjs');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../../../..');
['zipWriter.js', 'imageMetadata.js'].forEach(file => vm.runInThisContext(fs.readFileSync(path.join(root, file), 'utf8')));

before(() => launch());
after(close);
const read = item => ImageMetadata.read(new Uint8Array(fs.readFileSync(item.filename)));
const kindOf = item => fs.readFileSync(item.filename).subarray(0, 12).toString('latin1');
const newest = async extension => {
  await until(end => new Promise(r => chrome.downloads.search({ limit: 1, orderBy: ['-startTime'] },
    ([d]) => r(!!d && d.state === 'complete' && d.filename.endsWith(end)))), extension);
  return env.ui.evaluate(() => new Promise(r => chrome.downloads.search({ limit: 1, orderBy: ['-startTime'] }, ([d]) => r(d))));
};
const decode = item => env.ui.evaluate(async base64 => {
  const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
  const image = await Codecs.decode(new Blob([bytes])).catch(() => createImageBitmap(new Blob([bytes])));
  const canvas = new OffscreenCanvas(image.width, image.height);
  const context = canvas.getContext('2d');
  if (image instanceof ImageData) context.putImageData(image, 0, 0); else context.drawImage(image, 0, 0);
  return { width: image.width, height: image.height, middle: [...context.getImageData(image.width >> 1, image.height >> 1, 1, 1).data] };
}, fs.readFileSync(item.filename).toString('base64'));

test('AVIF and JPEG XL files are written and can be decoded again', async () => {
  await openUi('/gallery');
  await select(['large.png']);
  for (const [format, kind] of [['avif', /ftypavif/], ['jxl', /^\xff\n|JXL /]]) {
    const { items } = await download({ convertFrom: 'ALL', convertTo: format, quality: 70, maxSize: 512 });
    assert.equal(path.basename(items[0].filename), 'large.' + format);
    assert.match(kindOf(items[0]), kind);
    const image = await decode(items[0]);
    assert.deepEqual([image.width, image.height], [512, 384]);
    assert.ok(Math.abs(image.middle[0] - 130) < 15, String(image.middle));
  }
});

test('TIFF is converted to PNG with the right colours', async () => {
  await openUi('/formats');
  await select(['photo.tiff']);
  const { items } = await download({ convertFrom: 'ALL', convertTo: 'png' });
  assert.equal(path.basename(items[0].filename), 'photo.png');
  assert.deepEqual((await decode(items[0])).middle, [240, 130, 20, 255]);
});

test('HEIC is converted to JPEG', { skip: !process.env.SAMPLES && 'set SAMPLES to a folder with a.heic' }, async () => {
  await select(['a.heic']);
  const { items, summary } = await download({ convertFrom: 'HEIC', convertTo: 'jpeg', maxSize: 512 });
  assert.equal(path.basename(items[0].filename), 'a.jpg', JSON.stringify(summary));
  const image = await inspect(items[0].filename);
  assert.deepEqual([image.type, Math.max(image.width, image.height)], ['jpeg', 512]);
});

test('converted ZIP entries use the bundled codecs too', async () => {
  await select(['photo.tiff', 'rings.png']);
  const { items } = await download({ downloadAsZip: true, convertFrom: 'ALL', convertTo: 'avif' });
  const files = unzip(items[0].filename);
  assert.deepEqual(files.map(file => path.extname(file)), ['.avif', '.avif']);
  files.forEach(file => assert.match(kindOf({ filename: file }), /ftypavif/));
});

const answer = async value => {
  await env.ui.locator('#credentialsDialog').waitFor({ state: 'visible' });
  await shot('credentials');
  await env.ui.locator('#credentialsDialog button[value="' + value + '"]').click();
};

test('signed images: keep the original, convert anyway, or cancel', async () => {
  await openUi('/signed');
  await select(['signed.png', 'plain.png']);
  const convert = { convertFrom: 'ALL', convertTo: 'webp' };
  const [kept] = await Promise.all([download(convert), answer('keep')]);
  assert.deepEqual(kept.items.map(item => path.basename(item.filename)).sort(), ['plain.webp', 'signed.png']);
  assert.ok(read(kept.items.find(item => item.filename.endsWith('signed.png'))).credentials);
  const [converted] = await Promise.all([download(convert), answer('convert')]);
  const copy = read(converted.items.find(item => item.filename.includes('signed')));
  assert.deepEqual([copy.creator, copy.credentials], ['Ada & Co', null], 'the creator survives, the signature cannot');
  const before = await env.ui.evaluate(() => new Promise(r => chrome.downloads.search({}, all => r(all.length))));
  await env.ui.evaluate(() => document.getElementById('saveDownloadOptionsButton').click());
  await answer('');
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(await env.ui.evaluate(() => new Promise(r => chrome.downloads.search({}, all => r(all.length)))), before);
});

test('stored information can be removed without converting', async () => {
  await select(['signed.png']);
  const [{ items }] = await Promise.all([download({ metadata: 'remove' }), answer('convert')]);
  const left = read(items[0]);
  assert.deepEqual([left.creator, left.camera, left.hasLocation, left.credentials], ['', '', false, null]);
  assert.equal((await inspect(items[0].filename)).width, 400);
});

test('a ZIP says so when an image could not be cleaned', async () => {
  await openUi('/formats');
  await select(['photo.tiff', 'rings.png']);
  await download({ downloadAsZip: true, metadata: 'remove' });
  await toast('1 image(s) in the ZIP were not changed');
  await openUi('/signed');
});

test('origin check: badge, preview details, page licence and the exported list', async () => {
  await tool('trust');
  await toast('1 image with Content Credentials, 2 with creator or licence details');
  assert.match(await env.ui.locator('.imgContainer[imgsrc$="signed.png"]').innerText(), /Content Credentials/);
  await env.ui.evaluate(() => document.dispatchEvent(new CustomEvent('imagebatch:preview', { detail: ImageBatch.getVisible().find(i => i.url.endsWith('signed.png')).url })));
  const details = await env.ui.locator('#previewDetails').innerText();
  assert.match(details, /Ada & Co[\s\S]+Acme One[\s\S]+place it was taken[\s\S]+Test App; says AI was used to make it; signature not checked/);
  await shot('trust');
  await env.ui.locator('#previewClose').click();
  await env.ui.evaluate(() => ImageBatch.selectOnly([]));
  await tool('csv');
  const csv = fs.readFileSync((await newest('.csv')).filename, 'utf8');
  assert.match(csv, /plain\.png.*Ada Example.*https:\/\/example\.com\/licence/);
});

test('PDF, comic archive and contact sheet', async () => {
  await openUi('/gallery');
  await select(['large.png', 'rings.png', 'mask.png']);
  await tool('pdf');
  await toast('PDF saved with 3 images');
  const pdf = (await newest('.pdf')).filename;
  assert.match(path.basename(pdf), /^Gallery.*\.pdf$/);
  // macOS renders the first page itself, which proves the file is readable.
  if (process.platform === 'darwin') {
    execFileSync('sips', ['-s', 'format', 'png', pdf, '--out', pdf + '.png'], { stdio: 'ignore' });
    assert.equal((await inspect(pdf + '.png')).width, 600);
  }
  await tool('cbz');
  await toast('Comic archive saved');
  const pages = unzip((await newest('.cbz')).filename);
  assert.deepEqual(pages.map(file => path.basename(file)), ['1.png', '2.png', '3.png']);
  assert.equal((await inspect(pages[0])).width, 800);
  await tool('sheet');
  await toast('Contact sheet saved with 3 images');
  const sheet = await inspect((await newest('.jpg')).filename);
  assert.deepEqual([sheet.type, sheet.width, sheet.height], ['jpeg', 16 + 3 * 376, 16 + 404]);
  fs.copyFileSync((await newest('.jpg')).filename, path.join(process.env.SHOTS || env.files, 'contact-sheet.jpg'));
});

// The system's folder question cannot be answered by a script, so a folder in
// the browser's private storage takes its place. The code path is the same.
test('images, ZIPs and exports go to the chosen folder', async () => {
  await env.ui.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    await SaveFolder.remember(await root.getDirectoryHandle('chosen', { create: true }));
  });
  const inFolder = () => env.ui.evaluate(async () => {
    const found = {};
    const visit = async (folder, prefix) => {
      for await (const [name, handle] of folder.entries()) {
        if (handle.kind === 'directory') await visit(handle, prefix + name + '/'); else found[prefix + name] = (await handle.getFile()).size;
      }
    };
    await visit(await SaveFolder.chosen(), '');
    return found;
  });
  const { items, summary } = await download({ saveTo: 'folder', saveFolderName: 'trip' });
  assert.deepEqual([items.length, summary.done, summary.failed], [0, 3, 0]);
  await download({ saveTo: 'folder', saveFolderName: 'trip' });
  const files = await inFolder();
  assert.deepEqual(Object.keys(files).sort(), ['trip/large (1).png', 'trip/large.png', 'trip/mask (1).png', 'trip/mask.png', 'trip/rings (1).png', 'trip/rings.png']);
  assert.ok(files['trip/large.png'] > 1000);
  await tool('cbz');
  await toast('Comic archive saved');
  assert.ok(Object.keys(await inFolder()).some(name => name.endsWith('.cbz')));
});

test('without a chosen folder the picker page opens instead', async () => {
  await env.ui.evaluate(() => SaveFolder.forget());
  const opened = env.context.waitForEvent('page');
  await env.ui.evaluate(() => document.getElementById('saveDownloadOptionsButton').click());
  const picker = await opened;
  await picker.waitForLoadState();
  assert.match(picker.url(), /saveFolder\.html$/);
  assert.equal(await picker.locator('#folderPick').isVisible(), true);
  await shot('save-folder', picker);
  await picker.close();
});

test('no script errors were logged by the UI', () => assert.deepEqual(env.errors, []));
