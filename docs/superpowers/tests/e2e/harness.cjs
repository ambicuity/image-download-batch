// Shared set-up for the end-to-end tests: loads the unpacked extension in
// Chrome against a local website, and checks the files Chrome really saves.
//
//   npm install --prefix /some/dir playwright && npx --prefix /some/dir playwright install chromium
//   NODE_PATH=/some/dir/node_modules node --test docs/superpowers/tests/e2e/*.test.cjs
//
// CHROME_PATH selects another Chromium build; SHOTS=<dir> saves screenshots.
// Branded Google Chrome cannot be used: it ignores --load-extension.
const fs = require('node:fs');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { chromium } = require('playwright');
const { start } = require('./fixture-server.cjs');

const source = path.resolve(__dirname, '../../../..');
const NOT_SHIPPED = ['.git', '.github', 'docs', 'node_modules', '.claude'];
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'idb-e2e-'));
const files = path.join(profile, 'files');
const extension = path.join(profile, 'extension');
const errors = [];
// Live handles; tests read them after launch().
const env = { files, errors };

const shot = async (name, target = env.ui) => {
  if (process.env.SHOTS) await target.screenshot({ path: path.join(process.env.SHOTS, name + '.png') });
};
/** Open the UI in a tab while the fixture page stays the window's active tab. */
async function openUi(address, query = '') {
  await env.page.goto(env.site.origin + address);
  await env.page.waitForLoadState('networkidle');
  if (env.ui) await env.ui.close();
  env.ui = await env.context.newPage();
  await env.ui.setViewportSize({ width: 520, height: 700 });
  await env.ui.emulateMedia({ reducedMotion: 'reduce' });
  env.ui.on('pageerror', error => errors.push(error.message));
  env.ui.on('console', message => { if (message.type() === 'error' && !/Failed to load resource/.test(message.text())) errors.push(message.text()); });
  await env.ui.goto('chrome-extension://' + env.id + '/icon16.png');
  await env.page.bringToFront();
  await env.ui.goto('chrome-extension://' + env.id + '/popup.html' + query);
  await env.ui.waitForFunction(() => document.querySelectorAll('.imgContainer').length > 0);
  await env.ui.waitForFunction(() => ImageBatch.state.allImages.every(image => image.loaded || image.failed));
  // The grid is sorted again shortly after the last size is known.
  await env.ui.waitForFunction(() => ImageBatch.state.visible.every((image, i, all) => !i || image.w * image.h <= all[i - 1].w * all[i - 1].h));
}
const urls = () => env.ui.evaluate(() => ImageBatch.getVisible().map(image => image.url));
const names = async () => (await urls()).map(url => url.startsWith('data:') ? 'data' : url.split('/').pop());
const select = wanted => env.ui.evaluate(list => ImageBatch.selectOnly(
  ImageBatch.state.allImages.map(image => image.url).filter(url => list.some(name => url.endsWith(name)))), wanted);
const tool = async name => {
  await env.ui.waitForFunction(() => !PopupTools.isRunning() && document.getElementById('toolProgress').hidden);
  await env.ui.evaluate(value => { document.querySelectorAll('.toast').forEach(t => t.remove()); document.querySelector('[data-tool="' + value + '"]').click(); }, name);
};
const toast = (text, timeout) => env.ui.waitForFunction(
  value => [...document.querySelectorAll('.toast')].some(t => t.textContent.includes(value)), text, { timeout });

/** waitForFunction does not await promises, so async conditions are polled here. */
async function until(condition, argument) {
  for (let i = 0; i < 300; i++) {
    if (await env.ui.evaluate(condition, argument)) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('Timed out waiting for ' + condition);
}
/** Set download options, start the batch and wait until the queue is idle. */
async function download(options) {
  const since = await env.ui.evaluate(() => new Promise(r => chrome.downloads.search({ orderBy: ['-startTime'] }, all => r(all.map(d => d.id)))));
  await env.ui.evaluate(values => ImageBatch.applyOptions(Object.assign({
    saveFileAs: 'ORIGINAL_FILE_NAME', saveFileName: '', saveFolderName: '', convertFrom: '', convertTo: 'jpeg',
    downloadAsZip: false, quality: 92, maxSize: 0, skipDownloaded: false, metadata: 'keep', saveTo: 'downloads'
  }, values)), options);
  await env.ui.evaluate(() => chrome.storage.session.remove('imgdl_queueSummary'));
  await env.ui.evaluate(() => document.getElementById('saveDownloadOptionsButton').click());
  if (options.downloadAsZip) await until(known => new Promise(r => chrome.downloads.search({}, all => r(all.some(d => !known.includes(d.id) && d.state === 'complete')))), since);
  else await idle();
  const items = await env.ui.evaluate(known => new Promise(r => chrome.downloads.search({ orderBy: ['startTime'] }, all => r(all.filter(d => !known.includes(d.id))))), since);
  return { items, summary: await summary() };
}
const summary = () => env.ui.evaluate(() => chrome.storage.session.get('imgdl_queueSummary').then(v => v.imgdl_queueSummary));
const idle = () => until(() => chrome.storage.session.get('imgdl_queueSummary')
  .then(({ imgdl_queueSummary: s }) => !!s && s.total > 0 && s.queued + s.active === 0));
/** Decode a downloaded file in the browser: proves it is a valid image. */
const inspect = file => env.ui.evaluate(async ({ base64 }) => {
  const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
  const type = bytes[0] === 0xff ? 'jpeg' : bytes[0] === 0x89 ? 'png' : String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP' ? 'webp' : 'other';
  const bitmap = await createImageBitmap(new Blob([bytes]));
  return { type, width: bitmap.width, height: bitmap.height, bytes: bytes.length };
}, { base64: fs.readFileSync(file).toString('base64') });


/**
 * Tests run on a copy. Chrome's permission question cannot be answered by a
 * script, so unless `isAccessReal` is set the copy is granted all websites.
 */
function copyExtension(isAccessReal) {
  fs.cpSync(source, extension, { recursive: true, filter: file => !NOT_SHIPPED.includes(path.relative(source, file)) });
  if (isAccessReal) return;
  const file = path.join(extension, 'manifest.json');
  const { optional_host_permissions: hosts, ...manifest } = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...manifest, host_permissions: hosts }));
}
/** Extract with the system's own unzip, which also checks the archive. */
function unzip(archive) {
  const folder = fs.mkdtempSync(path.join(profile, 'unzipped-'));
  execFileSync('unzip', ['-q', archive, '-d', folder]);
  return fs.readdirSync(folder, { recursive: true }).map(name => path.join(folder, name)).filter(file => fs.statSync(file).isFile()).sort();
}

async function launch({ isAccessReal = false, args = [] } = {}) {
  copyExtension(isAccessReal);
  // Playwright renames downloads, so Chrome's own behaviour is restored below
  // and pointed at a temporary folder instead of the real Downloads folder.
  fs.mkdirSync(path.join(profile, 'Default'), { recursive: true });
  fs.mkdirSync(files);
  fs.writeFileSync(path.join(profile, 'Default', 'Preferences'),
    JSON.stringify({ download: { default_directory: files, prompt_for_download: false } }));
  env.site = await start();
  env.context = await chromium.launchPersistentContext(profile, {
    executablePath: process.env.CHROME_PATH || undefined, headless: false,
    args: ['--headless=new', '--disable-extensions-except=' + extension, '--load-extension=' + extension,
      '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', ...args]
  });
  // Everything is local, so a longer wait only delays the report of a failure.
  env.context.setDefaultTimeout(8000);
  const worker = env.context.serviceWorkers()[0] || await env.context.waitForEvent('serviceworker');
  env.id = new URL(worker.url()).host;
  // The welcome page opens by itself and would become the active tab later on.
  const isWelcome = tab => tab.url().endsWith('/welcome.html');
  const welcome = env.context.pages().find(isWelcome) || await env.context.waitForEvent('page', { predicate: async tab => { await tab.waitForLoadState(); return isWelcome(tab); } });
  env.page = env.context.pages().find(tab => tab !== welcome) || await env.context.newPage();
  await welcome.close();
  const cdp = await env.context.newCDPSession(env.page);
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'default' });
}
async function close() {
  await env.context.close();
  env.site.close();
  fs.rmSync(profile, { recursive: true, force: true });
}

module.exports = { env, profile, launch, close, shot, openUi, urls, names, select, tool, toast, until, download, summary, idle, inspect, unzip };
