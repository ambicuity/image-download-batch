// Runs the Firefox package in a real Firefox. Needs puppeteer-core:
//   FIREFOX_PATH=/path/to/firefox NODE_PATH=<dir>/node_modules node --test docs/superpowers/tests/e2e/firefox.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { start } = require('./fixture-server.cjs');

const root = path.resolve(__dirname, '../../../..');
const executablePath = process.env.FIREFOX_PATH;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function poll(check, what) {
  for (let i = 0; i < 250; i++) {
    const result = await Promise.resolve().then(check).catch(() => null);
    if (result) return result;
    await pause(100);
  }
  throw new Error('Timed out waiting for ' + what);
}

test('Firefox: access, scan, downloads, conversion, ZIP and PDF', { skip: !executablePath && 'set FIREFOX_PATH' }, async () => {
  const puppeteer = require('puppeteer-core');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'idb-firefox-'));
  const files = path.join(work, 'files');
  const site = await start();
  let browser;
  try {
    fs.mkdirSync(files);
    execFileSync(path.join(root, 'scripts/build-zip.sh'), [path.join(work, 'addon.zip'), 'firefox'], { stdio: 'ignore' });
    execFileSync('unzip', ['-q', path.join(work, 'addon.zip'), '-d', path.join(work, 'addon')]);
    browser = await puppeteer.launch({
      browser: 'firefox', headless: true, executablePath,
      // A lost call is repeated by poll() instead of holding up the test.
      protocolTimeout: 9000,
      // Lets this test read the add-on's own pages.
      env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' },
      extraPrefsFirefox: { 'extensions.webextOptionalPermissionPrompts': false, 'browser.download.dir': files, 'browser.download.folderList': 2 }
    });
    await browser.installExtension(path.join(work, 'addon'));
    const pageAt = pattern => poll(async () => {
      for (const page of await browser.pages()) if (pattern.test(await page.evaluate(() => location.href).catch(() => ''))) return page;
      return null;
    }, String(pattern));
    const welcome = await pageAt(/welcome\.html/);
    const page = await browser.newPage();
    await page.goto(site.origin + '/signed');
    await welcome.evaluate(() => { browser.tabs.create({ url: browser.runtime.getURL('popup.html?view=sidePanel') }); });
    const ui = await pageAt(/popup\.html/);
    await poll(() => ui.evaluate(() => !document.getElementById('accessPanel').hidden), 'the access panel');
    assert.equal(await ui.evaluate(() => document.getElementById('saveToRow').hidden), true, 'Firefox cannot save into a folder');
    await ui.click('#accessAllowAll');
    await poll(() => ui.evaluate(() => browser.permissions.getAll().then(all => all.origins.length === 2)), 'website access');
    await page.bringToFront();
    // The sidebar follows the active tab by itself.
    await poll(() => ui.evaluate(() => ImageBatch.state.tabUrl.endsWith('/signed') && ImageBatch.getVisible().length === 2), 'the images');
    const saved = async (options, name) => {
      await ui.evaluate(values => {
        ImageBatch.applyOptions({ saveFileAs: 'ORIGINAL_FILE_NAME', convertFrom: '', convertTo: 'jpeg', quality: 80, maxSize: 0, downloadAsZip: false, ...values });
        document.getElementById('saveDownloadOptionsButton').click();
      }, options);
      await poll(async () => {
        await ui.evaluate(() => { const dialog = document.getElementById('credentialsDialog'); if (dialog.open) dialog.querySelector('[value="convert"]').click(); });
        return fs.existsSync(path.join(files, name)) && fs.statSync(path.join(files, name)).size > 0;
      }, name);
      return fs.readFileSync(path.join(files, name));
    };
    assert.match((await saved({}, 'plain.png')).toString('latin1', 0, 4), /PNG/);
    assert.match((await saved({ convertFrom: 'ALL', convertTo: 'avif' }, 'signed.avif')).toString('latin1', 0, 12), /ftypavif/);
    await saved({ downloadAsZip: true }, 'images.zip');
    await poll(() => execFileSync('unzip', ['-tq', path.join(files, 'images.zip')]), 'a complete ZIP');
    await ui.evaluate(() => document.querySelector('[data-tool="pdf"]').click());
    await poll(() => fs.readFileSync(path.join(files, 'Signed.pdf')).toString('latin1').endsWith('%%EOF\n'), 'the PDF');
  } finally {
    if (browser) await browser.close();
    site.close();
    fs.rmSync(work, { recursive: true, force: true });
  }
});
