// Run with: node --test docs/superpowers/tests/features.test.cjs
// Unit tests for the v1.1 modules, loaded from the shipped source.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const fakeIndexedDb = require('./fake-indexeddb.cjs');
const root = path.resolve(__dirname, '../../..');
// Classic scripts, so run them as such instead of through require().
['filterTools.js', 'imageProcess.js', 'filenameTokens.js']
  .forEach(file => vm.runInThisContext(fs.readFileSync(path.join(root, file), 'utf8'), { filename: file }));
const { FilterTools: tools, ImageProcess: images, applyFilenameTokens, hashUrl } = globalThis;

const matches = (query, ...texts) => tools.matchesQuery(tools.parseQuery(query), texts);

test('query: words are combined with AND and ignore case', () => {
  assert.equal(matches('Cat JPG', 'https://x/cat.jpg'), true);
  assert.equal(matches('cat png', 'https://x/cat.jpg'), false);
  assert.equal(matches('', 'anything'), true);
});
test('query: -word excludes, and a lone dash is literal', () => {
  assert.equal(matches('-thumb', 'https://x/thumb/a.jpg'), false);
  assert.equal(matches('-thumb', 'https://x/full/a.jpg'), true);
  assert.equal(matches('-', 'https://x/a-b.jpg'), true);
});
test('query: /pattern/ is a regular expression and a broken one hides nothing', () => {
  assert.equal(matches('/img_\\d+\\.jpg$/', 'https://x/img_12.jpg'), true);
  assert.equal(matches('/img_\\d+\\.jpg$/', 'https://x/img_a.jpg'), false);
  assert.notEqual(tools.parseQuery('/(/').error, '');
  assert.equal(matches('/(/', 'https://x/a.jpg'), true);
});
test('formatBytes picks a readable unit', () => {
  assert.deepEqual([0, 512, 1536, 51200, 5 * 1048576].map(tools.formatBytes), ['0 B', '512 B', '1.5 KB', '50 KB', '5.0 MB']);
  assert.equal(tools.formatBytes(NaN), '');
});
test('pasted lists keep web and image data URLs only, without repeats', () => {
  const result = tools.parseUrlList('https://x/a.jpg\nhttps://x/a.jpg  javascript:alert(1)\nfile:///etc/passwd data:image/png;base64,AA== hello');
  assert.deepEqual(result, { urls: ['https://x/a.jpg', 'data:image/png;base64,AA=='], rejected: 3 });
});
test('CSV escapes quotes and disarms spreadsheet formulas', () => {
  const lines = tools.toCsv([{ index: 1, url: 'https://x/a,b.jpg', alt: '=HYPERLINK("x")', width: 5 }]).split('\r\n');
  assert.equal(lines[1], '1,,"https://x/a,b.jpg","\'=HYPERLINK(""x"")",5,,,,,,,,,,,,');
});
test('imported settings drop unknown keys and wrong types', () => {
  const schema = { a: 'string', b: 'boolean', c: 'object' };
  assert.deepEqual(tools.pickValidSettings({ a: 'x', b: 'yes', c: [1], d: 1 }, schema), { a: 'x' });
  assert.deepEqual(tools.pickValidSettings([], schema), {});
  assert.deepEqual(tools.pickValidSettings(null, schema), {});
});

test('resizing keeps the aspect ratio and never enlarges', () => {
  assert.deepEqual(images.computeTargetSize(4000, 2000, 1000), { width: 1000, height: 500 });
  assert.deepEqual(images.computeTargetSize(500, 200, 1000), { width: 500, height: 200 });
  assert.deepEqual(images.computeTargetSize(5000, 1, 100), { width: 100, height: 1 });
});
test('quality is clamped, with a default for bad input', () => {
  assert.deepEqual([50, 500, 'x', 0].map(images.normalizeQuality), [0.5, 1, 0.92, 0.92]);
});
test('near-duplicates keep the largest copy and leave other pictures alone', () => {
  const pixels = fn => { const d = []; for (let y = 0; y < 8; y++) for (let x = 0; x < 9; x++) d.push(...fn(x, y), 255); return d; };
  const make = (url, width, height, fn) => ({ ...images.fingerprintFromPixels(pixels(fn)), url, width, height });
  const down = (x) => [200 - x * 20, 200 - x * 20, 200 - x * 20];
  const up = (x) => [40 + x * 20, 40 + x * 20, 40 + x * 20];
  const list = [
    make('small', 100, 80, down), make('large', 1000, 800, down), make('mirrored', 100, 80, up),
    make('cropped', 100, 300, down), make('red', 100, 80, () => [255, 0, 0]), make('blue', 100, 80, () => [0, 0, 255])
  ];
  assert.deepEqual(images.findRedundantCopies(list), ['small']);
});

test('file names: page and image tokens', () => {
  const ctx = { name: 'a', ext: 'jpg', url: 'https://x/a.jpg', title: 'My / Page', alt: 'Red {index} fox', width: 800, height: 600, index: 3 };
  assert.equal(applyFilenameTokens('{title}-{alt}-{width}x{height}', ctx), 'My _ Page-Red {index} fox-800x600.jpg');
  assert.match(applyFilenameTokens('{hash}', ctx), /^[0-9a-f]{8}\.jpg$/);
  assert.equal(applyFilenameTokens('{alt}', { name: 'a', ext: 'jpg' }), 'a.jpg', 'an empty token falls back to the name');
});
test('hashUrl is stable and separates similar URLs', () => {
  assert.equal(hashUrl('https://x/1'), hashUrl('https://x/1'));
  const hashes = new Set(Array.from({ length: 20000 }, (_, i) => hashUrl('https://x/' + i)));
  assert.equal(hashes.size, 20000);
});

/* ------------------------------- download queue ------------------------------- */

function makeQueue({ session = {}, local = {}, failing = new Set(), indexedDB = fakeIndexedDb(), extras = {} } = {}) {
  const started = [];
  const listeners = {};
  const downloads = new Map();
  const area = store => ({
    get: (key, cb) => cb({ [key]: store[key] }),
    set: (values, cb) => { Object.assign(store, structuredClone(values)); cb(); }
  });
  const chrome = {
    runtime: { getURL: p => 'chrome-extension://id/' + p, onMessage: { addListener: fn => { listeners.message = fn; } } },
    storage: { session: area(session), local: area(local) },
    downloads: {
      onChanged: { addListener: fn => { listeners.changed = fn; } },
      search: ({ id }, cb) => cb(downloads.has(id) ? [{ id, state: downloads.get(id) }] : []),
      cancel: (id, cb) => { downloads.set(id, 'interrupted'); cb(); },
      download: (options, cb) => {
        started.push(options);
        downloads.set(started.length, 'in_progress');
        cb(started.length);
      }
    }
  };
  const context = vm.createContext({ chrome, indexedDB, URL, TextEncoder, TextDecoder, AbortController, console, setTimeout: fn => { setImmediate(fn); return 1; }, clearTimeout() {}, setInterval() {}, clearInterval() {}, ...extras });
  ['filenameTokens.js', 'sanitize.js', 'downloadNaming.js', 'imageProcess.js', 'downloadQueue.js']
    .forEach(file => vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context));
  const settle = async () => { for (let i = 0; i < 30; i++) await new Promise(r => setImmediate(r)); };
  return {
    started, session, local, settle, indexedDB,
    send: (message, sender = {}) => new Promise(resolve => { if (!listeners.message(message, sender, resolve)) resolve(null); }),
    async finishAll() {
      for (let id = 1; id <= started.length; id++) {
        if (downloads.get(id) !== 'in_progress') continue;
        const bad = failing.has(started[id - 1].url);
        downloads.set(id, bad ? 'interrupted' : 'complete');
        listeners.changed({ id, state: { current: downloads.get(id) }, error: bad ? { current: 'SERVER_FORBIDDEN' } : undefined });
      }
      await settle();
    }
  };
}
const batch = (count, options = {}) => ({
  msg: 'queueAdd', options, items: Array.from({ length: count }, (_, i) => ({ url: 'https://x/' + (i + 1) + '.jpg', index: i + 1 }))
});

test('queue: at most four downloads run at once and all finish', async () => {
  const q = makeQueue();
  await q.send(batch(10)); await q.settle();
  assert.equal(q.started.length, 4);
  for (let i = 0; i < 3; i++) await q.finishAll();
  assert.equal(q.started.length, 10);
  assert.equal((await q.send({ msg: 'queueStatus' })).summary.done, 10);
  assert.equal(q.started[9].filename, 'imgi_10_10.jpg');
});
test('queue: pause starts nothing new, resume continues, cancel stops the rest', async () => {
  const q = makeQueue();
  await q.send(batch(10)); await q.settle();
  await q.send({ msg: 'queuePause' }); await q.finishAll();
  assert.equal(q.started.length, 4);
  await q.send({ msg: 'queueResume' }); await q.settle();
  assert.equal(q.started.length, 8);
  const { summary } = await q.send({ msg: 'queueCancel' }); await q.settle();
  assert.deepEqual([summary.done, summary.cancelled, summary.active, summary.queued], [4, 6, 0, 0]);
  assert.equal(q.started.length, 8);
});
test('queue: failures are reported with the reason and can be retried', async () => {
  const failing = new Set(['https://x/2.jpg']);
  const q = makeQueue({ failing });
  await q.send(batch(3)); await q.settle(); await q.finishAll();
  const { summary } = await q.send({ msg: 'queueStatus' });
  assert.deepEqual([summary.done, summary.failed], [2, 1]);
  assert.equal(summary.failures[0].error, 'SERVER_FORBIDDEN');
  failing.clear();
  await q.send({ msg: 'queueRetry' }); await q.settle(); await q.finishAll();
  assert.equal((await q.send({ msg: 'queueStatus' })).summary.done, 3);
});
test('queue: repeats are skipped only when asked, and incognito leaves no history', async () => {
  const q = makeQueue();
  const run = async options => { await q.send(batch(2, options)); await q.settle(); await q.finishAll(); return (await q.send({ msg: 'queueStatus' })).summary; };
  await run({});
  assert.equal(q.local.imgdl_history, undefined, 'nothing is remembered by default');
  await run({ skipDownloaded: true, incognito: true });
  assert.equal(q.local.imgdl_history, undefined, 'nothing is remembered in incognito');
  assert.equal((await run({ skipDownloaded: true })).done, 2);
  assert.ok(!JSON.stringify(q.local.imgdl_history).includes('https'), 'history holds hashes, not addresses');
  assert.equal((await run({ skipDownloaded: true })).skipped, 2);
  await q.send({ msg: 'historyClear' });
  assert.equal((await run({ skipDownloaded: true })).done, 2);
});
test('queue: an unfinished batch continues after the worker restarts', async () => {
  const first = makeQueue();
  await first.send(batch(6)); await first.settle(); await first.finishAll();
  await first.send({ msg: 'queuePause' }); await first.finishAll(); await first.settle();
  const second = makeQueue({ session: first.session });
  await second.send({ msg: 'queueResume' }); await second.settle(); await second.finishAll();
  const { summary } = await second.send({ msg: 'queueStatus' });
  assert.deepEqual([summary.done, summary.total], [6, 6]);
});
test('queue: web pages cannot send queue commands', async () => {
  const q = makeQueue();
  assert.equal(await q.send(batch(1), { tab: { id: 1 }, url: 'https://evil.test/' }), null);
  assert.equal(q.started.length, 0);
});

const embedded = (count, options = {}) => ({
  msg: 'queueAdd', options, items: Array.from({ length: count }, (_, i) => ({ url: 'data:image/png;base64,' + i + 'A'.repeat(9000), index: i + 1 }))
});
test('queue: a restarted worker continues without being asked', async () => {
  const first = makeQueue();
  await first.send(batch(6)); await first.settle();
  // Killed while every active item was still being prepared: no download id yet.
  const interrupted = structuredClone(first.session);
  interrupted.imgdl_queueState.items.forEach(item => { delete item.downloadId; });
  const second = makeQueue({ session: interrupted });
  await second.settle();
  assert.equal(second.started.length, 4);
});
test('queue: cancel also stops a batch that is still being added', async () => {
  const q = makeQueue();
  const adding = q.send(embedded(6));
  const { summary } = await q.send({ msg: 'queueCancel' });
  await adding; await q.settle(); await q.finishAll();
  assert.deepEqual([summary.cancelled, summary.active, summary.queued], [6, 0, 0]);
});
test('queue: embedded images stay out of session storage and are removed when saved', async () => {
  const q = makeQueue();
  await q.send(embedded(3)); await q.settle();
  assert.equal(q.indexedDB.records.size, 3);
  assert.ok(JSON.stringify(q.session).length < 5000, 'no image data in the state');
  assert.ok(q.started[0].url.length > 9000, 'the full image is downloaded');
  await q.finishAll(); await q.settle();
  assert.equal(q.indexedDB.records.size, 0);
});
test('queue: incognito images are never written to disk', async () => {
  const q = makeQueue();
  await q.send(embedded(3, { incognito: true })); await q.settle();
  assert.equal(q.indexedDB.records.size, 0);
  assert.equal(q.started.length, 3);
});
test('queue: image data left by an earlier browser session is deleted', async () => {
  const q = makeQueue({ indexedDB: fakeIndexedDb(new Map([[7, 'data:image/png;base64,AA']])) });
  await q.settle();
  assert.equal(q.indexedDB.records.size, 0);
});
test('queue: when the image cannot be fetched for conversion, the original is saved', async () => {
  const q = makeQueue({ extras: { AbortSignal, fetch: async () => ({ ok: false, status: 403 }) } });
  await q.send(batch(1, { maxSize: 100 })); await q.settle(); await q.finishAll();
  const { summary } = await q.send({ msg: 'queueStatus' });
  assert.deepEqual([summary.done, summary.unconverted, q.started[0].url], [1, 1, 'https://x/1.jpg']);
});
test('queue: a batch sent in parts keeps one total', async () => {
  const q = makeQueue();
  await q.send(batch(2)); await q.settle(); await q.finishAll();
  await q.send({ ...batch(2), continues: true }); await q.settle(); await q.finishAll();
  assert.equal((await q.send({ msg: 'queueStatus' })).summary.total, 4);
});
