/*
 * siteScripts.js — worker side of per-site access and page picking.
 * inject.js runs by itself only on websites the user approved.
 */
(function () {
  'use strict';

  const SCRIPT_ID = 'imgdl_inject';
  const PICKS_KEY = 'imgdl_picks';
  const MAX_PICKS = 2000;
  const MAX_URL_LENGTH = 4096;
  const EXCLUDED = ['json', 'pdf', 'jpeg', 'jpg', 'png', 'svg'].map(type => '*://*/*.' + type);
  let updates = Promise.resolve();

  async function registerScripts() {
    const { origins = [] } = await chrome.permissions.getAll();
    const registered = await chrome.scripting.getRegisteredContentScripts({ ids: [SCRIPT_ID] });
    if (registered.length) await chrome.scripting.unregisterContentScripts({ ids: [SCRIPT_ID] });
    if (!origins.length) return;
    await chrome.scripting.registerContentScripts([{ id: SCRIPT_ID, js: ['inject.js'], matches: origins, excludeMatches: EXCLUDED }]);
  }

  async function registerIfMissing() {
    const registered = await chrome.scripting.getRegisteredContentScripts({ ids: [SCRIPT_ID] });
    if (!registered.length) await registerScripts();
  }

  /** Changes can arrive together; each one must see the result of the last. */
  function updateScripts() {
    updates = updates.then(registerScripts).catch(error => console.error('Could not update the page script:', error));
    return updates;
  }

  /** Images picked on the page wait here, because the popup is closed meanwhile. */
  async function savePicks(message, sender) {
    const urls = (Array.isArray(message.urls) ? message.urls : [])
      .filter(url => typeof url === 'string' && /^https?:/i.test(url) && url.length <= MAX_URL_LENGTH).slice(0, MAX_PICKS);
    await chrome.storage.session.set({ [PICKS_KEY]: { tabId: sender.tab.id, pageUrl: sender.url, urls } });
    if (message.isDone && chrome.action.openPopup) {
      // The badge tells the user what to do where the popup cannot be opened for them.
      await chrome.action.openPopup().catch(() => chrome.action.setBadgeText({ tabId: sender.tab.id, text: String(urls.length) }));
    }
  }

  chrome.runtime.onMessage.addListener((message, sender) => {
    if (!message || message.type !== 'imgdl_picked' || !sender.tab || sender.frameId !== 0) return false;
    savePicks(message, sender).catch(error => console.error('Could not keep the picked images:', error));
    return false;
  });

  if (chrome.permissions && chrome.permissions.onAdded) {
    chrome.permissions.onAdded.addListener(updateScripts);
    chrome.permissions.onRemoved.addListener(updateScripts);
    chrome.runtime.onInstalled.addListener(updateScripts);
    chrome.runtime.onStartup.addListener(updateScripts);
    // After an update the script may be missing although websites are approved.
    updates = updates.then(registerIfMissing).catch(error => console.error('Could not check the page script:', error));
  }
})();
