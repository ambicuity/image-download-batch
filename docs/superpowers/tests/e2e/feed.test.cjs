// End-to-end test for auto-scroll. It has its own file because it is slow:
// the page must be given time to load after every step.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { env, launch, close, openUi, names, tool, toast } = require('./harness.cjs');
const SCROLL_TIMEOUT = 30000;

before(() => launch());
after(close);

test('auto-scroll collects a feed that also drops old images', async () => {
  await openUi('/feed');
  const first = (await names()).length;
  await tool('autoscroll');
  await toast('new image', SCROLL_TIMEOUT);
  const found = await names();
  assert.ok(first < 15, 'starts with ' + first);
  assert.equal(new Set(found).size, 30, 'all 30 feed images, got ' + found.length);
  assert.equal(await env.page.evaluate(() => scrollY), 0, 'scroll position is restored');
});

test('no script errors were logged by the UI', () => assert.deepEqual(env.errors, []));
