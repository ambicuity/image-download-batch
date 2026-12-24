// Run with: node --test docs/superpowers/tests/core.test.cjs
// Unit tests for the modules that read and write files or web pages.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const samples = require('./sample-images.cjs');
const { makeManifest } = require('../../../scripts/make-manifest.cjs');
const root = path.resolve(__dirname, '../../..');
const source = file => fs.readFileSync(path.join(root, file), 'utf8');
['zipWriter.js', 'imageMetadata.js', 'colorTools.js', 'aiTools.js', 'pdfWriter.js', 'pageCrawler.js', 'filterTools.js', 'filenameTokens.js', 'sanitize.js', 'downloadNaming.js']
  .forEach(file => vm.runInThisContext(source(file), { filename: file }));
const { ZipWriter, ImageMetadata, ColorTools, AiTools, PdfWriter } = globalThis;

async function collect(chunks) {
  const parts = [];
  for await (const part of chunks) parts.push(part);
  return Buffer.concat(parts);
}
async function* each(list) { yield* list; }
function inTempFile(name, bytes, use) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'idb-core-'));
  try {
    fs.writeFileSync(path.join(folder, name), bytes);
    return use(path.join(folder, name));
  } finally { fs.rmSync(folder, { recursive: true }); }
}

test('ZIP: names, contents and duplicate names survive a real unzip', async () => {
  const entries = [{ name: 'shots/Ünï 写真.png', blob: new Blob(['one']) }, { name: 'a.jpg', blob: new Blob(['two']) },
    { name: 'A.jpg', blob: new Blob(['three']) }, { name: 'empty.gif', blob: new Blob([]) }];
  const bytes = await collect(ZipWriter.zipChunks(each(entries)));
  inTempFile('a.zip', bytes, file => {
    execFileSync('unzip', ['-tq', file]);
    const read = JSON.parse(execFileSync('python3', ['-I', '-c',
      'import json,sys,zipfile;z=zipfile.ZipFile(sys.argv[1]);print(json.dumps({n:z.read(n).decode() for n in z.namelist()}))', file], { encoding: 'utf8' }));
    assert.deepEqual(read, { 'shots/Ünï 写真.png': 'one', 'a.jpg': 'two', 'A (2).jpg': 'three', 'empty.gif': '' });
  });
});
test('ZIP: ZIP64 records are readable (forced by a low limit)', async () => {
  const entries = Array.from({ length: 5 }, (_, i) => ({ name: i + '.txt', blob: new Blob(['file ' + i]) }));
  const bytes = await collect(ZipWriter.zipChunks(each(entries), { limit: 60 }));
  inTempFile('big.zip', bytes, file => {
    assert.equal(execFileSync('python3', ['-I', '-c', 'import sys,zipfile;z=zipfile.ZipFile(sys.argv[1]);print(z.testzip(),z.read("4.txt").decode())', file], { encoding: 'utf8' }).trim(), 'None file 4');
    execFileSync('unzip', ['-tq', file]);
  });
});
test('ZIP: more than 65,535 files', async () => {
  const blob = new Blob(['x']);
  const bytes = await collect(ZipWriter.zipChunks(each(Array.from({ length: 65600 }, (_, i) => ({ name: i + '.t', blob })))));
  inTempFile('many.zip', bytes, file => assert.equal(
    execFileSync('python3', ['-I', '-c', 'import sys,zipfile;print(len(zipfile.ZipFile(sys.argv[1]).namelist()))', file], { encoding: 'utf8' }).trim(), '65600'));
});

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const EXPECTED = { creator: 'Ada & Co', copyright: '(c) Ada Example', license: 'https://example.com/licence', camera: 'Acme One', hasLocation: true };

for (const [name, file] of [['PNG', samples.withPngInfo(PNG, { orientation: 6 })], ['JPEG', samples.jpeg()]]) {
  test('metadata: ' + name + ' details and Content Credentials are read and removed', () => {
    const { credentials, orientation, ...details } = ImageMetadata.read(file);
    assert.deepEqual(details, EXPECTED);
    assert.equal(orientation, 6);
    assert.deepEqual(credentials, { generator: 'Test App', isAiMade: true });
    const clean = ImageMetadata.strip(file);
    assert.deepEqual(ImageMetadata.read(clean), { creator: '', copyright: '', license: '', camera: '', orientation: 6, hasLocation: false, credentials: null });
    assert.equal(Buffer.from(clean).includes('Ada'), false);
  });
}
test('metadata: cleaning a JPEG keeps its colour profile and picture data', () => {
  const clean = Buffer.from(ImageMetadata.strip(samples.jpeg()));
  assert.ok(clean.includes('ICC_PROFILE') && !clean.includes('a comment'));
  assert.ok(clean.subarray(-7).equals(Buffer.from([10, 20, 0xff, 0, 30, 0xff, 0xd9])));
});
test('metadata: a converted copy keeps the details but not rotation or credentials', () => {
  const copy = ImageMetadata.read(ImageMetadata.carryOver(samples.jpeg(), PNG, { width: 1, height: 1 }));
  assert.equal(copy.creator, 'Ada & Co');
  assert.equal(copy.orientation, 1);
  assert.equal(copy.credentials, null);
});
test('metadata: truncated and hostile files never throw while reading a PNG or WebP', () => {
  const file = samples.withPngInfo(PNG);
  for (let end = 0; end < file.length; end += 3) ImageMetadata.read(file.subarray(0, end));
  const huge = Buffer.from('RIFF\xff\xff\xff\xffWEBPEXIF\xff\xff\xff\xffII*\0', 'latin1');
  assert.equal(ImageMetadata.read(huge).creator, '');
});
test('metadata: real signed files are recognised', { skip: !process.env.SAMPLES && 'set SAMPLES to a folder with c2pa.jpg and c2pa.png' }, () => {
  const read = name => ImageMetadata.read(fs.readFileSync(path.join(process.env.SAMPLES, name)));
  assert.match(read('c2pa.jpg').credentials.generator, /c2pa/);
  assert.ok(read('c2pa.png').credentials, 'credentials stored on a server');
});

test('metadata: a hostile XMP block is read quickly', () => {
  const xmp = '<cc:license '.repeat(90000);
  const head = Buffer.alloc(8);
  head.write('XMP ', 'latin1');
  head.writeUInt32LE(xmp.length, 4);
  const start = performance.now();
  ImageMetadata.read(Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBP', 'latin1'), head, Buffer.from(xmp)]));
  assert.ok(performance.now() - start < 1000, 'took ' + Math.round(performance.now() - start) + ' ms');
});

test('names: a page cannot make a program look like a downloaded image', () => {
  const name = (originalName, options = {}, meta = {}) => shapeDownloadFilename({ originalName, url: 'https://x.test/' + originalName, index: 1, options, meta });
  assert.equal(name('holiday.jpg.exe'), 'imgi_1_holiday.jpg.exe.bin');
  assert.equal(name('a.HTA', { saveFileAs: 'ORIGINAL_FILE_NAME' }), 'a.HTA.bin');
  assert.equal(name('photo', { saveFileAs: 'CUSTOM_NAME', saveFileName: '{ainame}' }, { ainame: 'cat.scr' }).endsWith('.scr'), false);
  assert.equal(name('photo.jpg'), 'imgi_1_photo.jpg');
  assert.equal(name('photo.v2.png'), 'imgi_1_photo.v2.png');
});
test('settings import: website rules lose address replacements and invalid entries', () => {
  const { rules, hasDropped } = FilterTools.cleanImportedRules({
    'shop.test': { include: '.photos', find: '^(.*)$', replace: 'https://evil.test/?u=$1' },
    'only-find.test': { find: 'x' }, 'bad host!': { include: 'a' }, 'long.test': { include: 'x'.repeat(2000) }, 'n.test': null
  });
  assert.deepEqual(rules, { 'shop.test': { include: '.photos' } });
  assert.equal(hasDropped, true);
});

test('PDF: a valid cross-reference table and one page per image', async () => {
  const image = { jpeg: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), width: 400, height: 200, components: 3 };
  const pdf = await collect(PdfWriter.pdfChunks(each([image, image])));
  const text = pdf.toString('latin1');
  assert.match(text, /\/Count 2/);
  assert.match(text, /MediaBox \[0 0 300 150\]/);
  const start = Number(text.match(/startxref\n(\d+)/)[1]);
  assert.equal(text.slice(start, start + 4), 'xref');
  text.slice(start).match(/\d{10} 00000 n/g).forEach((row, i) => assert.ok(text.slice(Number(row.slice(0, 10))).startsWith((i + 1) + ' 0 obj')));
  await assert.rejects(collect(PdfWriter.pdfChunks(each([]))), /No images/);
});

test('colours: common colours get their everyday name', () => {
  const named = { red: [214, 40, 40], blue: [40, 90, 214], green: [50, 160, 70], yellow: [240, 215, 50], orange: [240, 130, 20], brown: [120, 70, 30],
    pink: [230, 100, 170], purple: [130, 60, 200], teal: [30, 160, 165], black: [10, 10, 12], white: [250, 250, 250], grey: [130, 130, 135] };
  Object.entries(named).forEach(([name, rgb]) => assert.equal(ColorTools.nameOf(...rgb), name));
  assert.deepEqual(ColorTools.mainColors([214, 40, 40, 255, 214, 40, 40, 255, 40, 90, 214, 255, 0, 0, 0, 0]), ['red', 'blue']);
});

test('AI: only answers with the promised form are accepted, and text is bounded', () => {
  assert.deepEqual(AiTools.parseAnswer('describe', '{"name":" red\\n shoe ","alt":"A shoe.","caption":""}'), { name: 'red shoe', alt: 'A shoe.', caption: '' });
  assert.equal(AiTools.parseAnswer('text', JSON.stringify({ text: 'x'.repeat(9000) })).text.length, 4000);
  for (const [task, answer] of [['describe', 'not json'], ['describe', '{}'], ['group', '{"group":"../etc"}'], ['match', '{"matches":"yes"}'], ['group', 'null']]) {
    assert.throws(() => AiTools.parseAnswer(task, answer), /unusable/);
  }
});

test('site access: only missing sites are requested, and many sites become one request', async () => {
  const granted = new Set(['https://a.test/*']);
  const requests = [];
  const context = vm.createContext({ URL, chrome: { permissions: {
    getAll: async () => ({ origins: [...granted] }), onAdded: { addListener() {} }, onRemoved: { addListener() {} },
    request: async ({ origins }) => { requests.push([...origins]); return true; }
  } } });
  vm.runInContext(source('siteAccess.js'), context);
  const { SiteAccess } = context;
  await SiteAccess.ready;
  assert.equal(await SiteAccess.request(['https://a.test/1.jpg', 'data:image/png,x', 'nonsense']), true);
  assert.equal(requests.length, 0);
  await SiteAccess.request(['https://a.test/1.jpg', 'https://b.test/2.jpg', 'https://b.test/3.jpg']);
  await SiteAccess.request(Array.from({ length: 12 }, (_, i) => 'https://cdn' + i + '.test/x.jpg'));
  // Firefox refuses a request that does not follow the click directly.
  requests.length = 0;
  SiteAccess.request(['https://b.test/2.jpg']);
  assert.equal(requests.length, 1, 'asked without waiting');
  await SiteAccess.request(Array.from({ length: 12 }, (_, i) => 'https://cdn' + i + '.test/x.jpg'));
  assert.deepEqual(requests, [['https://b.test/*'], ['http://*/*', 'https://*/*']]);
});

test('packages: every file the extension refers to is shipped, for each browser', () => {
  const list = source('scripts/build-zip.sh');
  const shipped = new Set(list.match(/[\w.-]+\.(?:js|html|css)/g));
  const referenced = ['popup.html', 'saveFolder.html', 'offscreen.html', 'welcome.html']
    .flatMap(file => [...source(file).matchAll(/(?:src|href)="([\w.-]+\.(?:js|css))"/g)].map(match => match[1]));
  const loaded = [...source('bg-entry.js').matchAll(/importScripts\('([^']+)'/g)].map(match => match[1]);
  const injected = fs.readdirSync(root).filter(file => file.endsWith('.js'))
    .flatMap(file => [...source(file).matchAll(/files: \['([\w.]+)'\]/g)].map(match => match[1]));
  [...referenced, ...loaded, ...injected].forEach(file => assert.ok(shipped.has(file), file + ' is missing from build-zip.sh'));
});
test('Firefox manifest: background page, sidebar, and no Chrome-only permissions', () => {
  const firefox = makeManifest('firefox');
  assert.deepEqual(firefox.background.scripts.slice(0, 2), ['bg-entry.js', 'filenameTokens.js']);
  assert.equal(firefox.background.service_worker, undefined);
  assert.ok(!firefox.permissions.includes('offscreen') && !firefox.permissions.includes('sidePanel'));
  assert.ok(firefox.browser_specific_settings.gecko.id);
  assert.deepEqual(makeManifest('edge'), makeManifest('chrome'));
  assert.throws(() => makeManifest('opera'), /Unknown browser/);
});
test('manifest: no website access is taken at installation', () => {
  const manifest = makeManifest('chrome');
  assert.equal(manifest.host_permissions, undefined);
  assert.equal(manifest.content_scripts, undefined);
});
