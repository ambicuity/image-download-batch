/* pagePicker.js — click images on the page to select them. */
(function () {
  'use strict';

  if (globalThis.__idbPicker) { globalThis.__idbPicker.start(); return; }

  const HIGHLIGHT = '3px solid #f4a261';
  const picked = new Map();
  let bar = null;

  const report = isDone => chrome.runtime.sendMessage({ type: 'imgdl_picked', urls: [...picked.keys()], isDone })
    .catch(() => { finish(); });

  /** The image under the pointer, also when a transparent layer covers it. */
  function imageAt(x, y) {
    for (const element of document.elementsFromPoint(x, y)) {
      if (element === bar) return null;
      if (element.tagName === 'IMG') return { element, url: element.currentSrc || element.src };
      if (element.tagName === 'VIDEO' && element.poster) return { element, url: element.poster };
      const [, address] = getComputedStyle(element).backgroundImage.match(/url\("([^"]+)"\)/) || [];
      if (address) return { element, url: address };
    }
    return null;
  }

  function toggle(found) {
    if (picked.has(found.url)) {
      found.element.style.outline = picked.get(found.url).outline;
      picked.delete(found.url);
    } else {
      picked.set(found.url, { element: found.element, outline: found.element.style.outline });
      found.element.style.outline = HIGHLIGHT;
    }
    showCount();
    report(false);
  }

  function onClick(event) {
    if (event.composedPath().includes(bar)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    // Only the user's own clicks count, not ones the page makes up.
    if (event.type !== 'click' || !event.isTrusted) return;
    const found = imageAt(event.clientX, event.clientY);
    if (found && /^https?:/.test(found.url)) toggle(found);
  }

  function onKey(event) {
    if (event.key !== 'Escape' || !event.isTrusted) return;
    event.preventDefault();
    picked.forEach(({ element, outline }) => { element.style.outline = outline; });
    picked.clear();
    report(false);
    finish();
  }

  const EVENTS = ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup'];

  function showCount() {
    const label = bar.shadowRoot.querySelector('span');
    label.textContent = picked.size ? picked.size + ' selected' : 'Click images to select them';
  }

  function createBar() {
    const host = document.createElement('div');
    host.style.cssText = 'all:initial;position:fixed;z-index:2147483647;left:50%;bottom:24px;transform:translateX(-50%)';
    // Open, so that tests and assistive tools can reach the button.
    const root = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = '.bar{display:flex;gap:14px;align-items:center;padding:10px 14px;border-radius:10px;background:#13131a;' +
      'color:#f4f1ec;font:14px system-ui;box-shadow:0 8px 32px #0008}button{font:600 14px system-ui;min-height:32px;padding:4px 14px;' +
      'border:0;border-radius:6px;background:#f4a261;color:#1a1206;cursor:pointer}button:focus-visible{outline:2px solid #fff;outline-offset:2px}';
    const box = document.createElement('div');
    box.className = 'bar';
    box.setAttribute('role', 'status');
    const done = document.createElement('button');
    done.type = 'button';
    done.textContent = 'Done';
    done.addEventListener('click', event => { if (event.isTrusted) { report(true); finish(); } });
    box.append(document.createElement('span'), done);
    root.append(style, box);
    document.documentElement.append(host);
    return host;
  }

  function finish() {
    EVENTS.forEach(name => window.removeEventListener(name, onClick, true));
    window.removeEventListener('keydown', onKey, true);
    picked.forEach(({ element, outline }) => { element.style.outline = outline; });
    picked.clear();
    if (bar) bar.remove();
    bar = null;
  }

  function start() {
    if (bar) return;
    bar = createBar();
    showCount();
    EVENTS.forEach(name => window.addEventListener(name, onClick, true));
    window.addEventListener('keydown', onKey, true);
  }

  globalThis.__idbPicker = { start, finish };
  start();
})();
