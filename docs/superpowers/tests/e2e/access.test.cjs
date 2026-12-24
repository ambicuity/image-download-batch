// End-to-end tests with the real permissions: no website access at the start.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { env, launch, close, shot, tool, toast, until, idle, summary } = require('./harness.cjs');

before(async () => {
  await launch({ isAccessReal: true, args: ['--enable-unsafe-extension-debugging'] });
  await env.page.goto(env.site.origin + '/gallery');
  env.ui = await env.context.newPage();
  await env.ui.setViewportSize({ width: 520, height: 700 });
  env.ui.on('pageerror', error => env.errors.push(error.message));
  await env.ui.goto('chrome-extension://' + env.id + '/icon16.png');
  await env.page.bringToFront();
  await env.ui.goto('chrome-extension://' + env.id + '/popup.html');
});
after(close);

/** Click the toolbar icon through Chrome's debugging interface. */
async function clickIcon() {
  const cdp = await env.context.browser().newBrowserCDPSession();
  const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{ type: 'tab' }] });
  const tab = targetInfos.find(target => target.url.startsWith(env.site.origin));
  await cdp.send('Extensions.triggerAction', { id: env.id, targetId: tab.targetId });
}

test('nothing is granted at installation, and an unreadable page is explained', async () => {
  await env.ui.locator('#accessPanel').waitFor({ state: 'visible' });
  assert.deepEqual(await env.ui.evaluate(() => chrome.permissions.getAll().then(all => all.origins || [])), []);
  assert.match(await env.ui.locator('#accessPanel').innerText(), /cannot read this page yet/);
  await shot('access');
});

test('clicking the toolbar icon is enough to scan and download from the page', async () => {
  await env.page.bringToFront();
  await clickIcon();
  await until(() => chrome.scripting.executeScript({ target: { tabId: ImageBatch.state.tabId }, func: () => 1 }).then(() => true, () => false));
  await env.ui.evaluate(() => ImageBatch.rescan());
  await env.ui.waitForFunction(() => ImageBatch.getVisible().length >= 9);
  assert.equal(await env.ui.locator('#accessPanel').isVisible(), false);
  await env.ui.evaluate(() => {
    ImageBatch.selectOnly(ImageBatch.state.allImages.map(i => i.url).filter(url => /large|rings/.test(url) && !url.startsWith('data:')));
    globalThis.asked = [];
    chrome.permissions.request = async details => { asked.push(details.origins); return false; };
    document.getElementById('saveDownloadOptionsButton').click();
  });
  await idle();
  assert.deepEqual([(await summary()).done, (await summary()).failed], [2, 0]);
  assert.deepEqual(await env.ui.evaluate(() => asked), [], 'plain downloads need no extra access');
});

test('tools that read image files ask first, and stop when declined', async () => {
  await tool('duplicates');
  await toast('needs access to the websites');
  assert.deepEqual(await env.ui.evaluate(() => asked), [['http://127.0.0.1/*']]);
});

test('no script errors were logged by the UI', () => assert.deepEqual(env.errors, []));
