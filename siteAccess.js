/*
 * siteAccess.js — the extension starts without access to any website. Opening
 * it gives access to the current tab only; anything beyond that is requested
 * here, for the sites an action needs.
 */
(function () {
  'use strict';

  const ALL_SITES = ['http://*/*', 'https://*/*'];
  // A longer list is unreadable in the browser's question, so ask for all sites.
  const MAX_LISTED_SITES = 8;

  function originOf(url) {
    try {
      const { protocol, hostname } = new URL(url);
      return protocol === 'http:' || protocol === 'https:' ? protocol + '//' + hostname + '/*' : '';
    } catch (error) {
      return '';
    }
  }

  // Firefox only asks when the request follows a click directly, so what is
  // already approved must be known before the click.
  let approved = [];
  async function refresh() {
    const { origins = [] } = await chrome.permissions.getAll();
    approved = origins;
  }
  const ready = refresh();
  chrome.permissions.onAdded.addListener(refresh);
  chrome.permissions.onRemoved.addListener(refresh);

  const hasAll = () => ALL_SITES.every(origin => approved.includes(origin)) ||
    ['<all_urls>', '*://*/*'].some(origin => approved.includes(origin));

  /** The sites among these addresses that are not approved yet. */
  function listMissing(urls) {
    const origins = [...new Set(urls.map(originOf).filter(Boolean))];
    return hasAll() ? [] : origins.filter(origin => !approved.includes(origin));
  }

  async function ask(origins) {
    try {
      return await chrome.permissions.request({ origins });
    } catch (error) {
      throw new Error('The browser could not ask for website access here. Open the preferences and choose "Allow all websites".');
    }
  }

  /** Must be called from a click. Resolves to false when the user declines. */
  function request(urls) {
    const origins = listMissing(urls);
    if (!origins.length) return Promise.resolve(true);
    return ask(origins.length > MAX_LISTED_SITES ? ALL_SITES : origins);
  }

  /** Like request(), but stops the calling tool when access was declined. */
  async function require(urls) {
    if (!await request(urls)) throw new Error('This needs access to the websites that host the images. Nothing was changed.');
  }

  globalThis.SiteAccess = {
    ALL_SITES, originOf, ready, request, require,
    missing: async urls => { await ready; return listMissing(urls); },
    hasAll: async () => { await refresh(); return hasAll(); },
    requestAll: () => ask(ALL_SITES),
    async removeAll() {
      const { origins = [] } = await chrome.permissions.getAll();
      return !origins.length || chrome.permissions.remove({ origins });
    }
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = globalThis.SiteAccess;
})();
