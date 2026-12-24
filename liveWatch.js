/* liveWatch.js — tells the open popup or side panel when the page gains images. */
(function () {
  'use strict';

  if (globalThis.__idbLiveWatch) return;
  globalThis.__idbLiveWatch = true;

  const SETTLE_MS = 700;
  const ATTRIBUTES = ['src', 'srcset', 'style', 'data-src', 'poster'];

  // The connection ends with the popup, and with it the watching.
  chrome.runtime.onConnect.addListener(port => {
    if (port.name !== 'imgdl_live') return;
    let timer = null;
    const observer = new MutationObserver(() => {
      if (timer !== null) return;
      timer = setTimeout(() => { timer = null; port.postMessage({ changed: true }); }, SETTLE_MS);
    });
    observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ATTRIBUTES });
    port.onDisconnect.addListener(() => { observer.disconnect(); clearTimeout(timer); });
  });
})();
