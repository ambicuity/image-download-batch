/*
 * popup-access.js — asks for site access, and settles what must be known
 * before a download starts: access, the target folder, Content Credentials.
 */
(function () {
  'use strict';

  const CREDENTIAL_CONCURRENCY = 6;
  const byId = id => document.getElementById(id);

  // --- the page itself -----------------------------------------------------------

  const isBrowserPage = message => /chrome:|extensions gallery|webstore|about:|moz-extension|view-source|error page/i.test(message);

  document.addEventListener('imagebatch:scanfailed', event => {
    if (isBrowserPage(event.detail)) return;
    event.preventDefault();
    const origin = SiteAccess.originOf(ImageBatch.state.tabUrl);
    byId('accessAllowSite').hidden = !origin;
    byId('accessAllowSite').textContent = origin ? 'Allow ' + new URL(ImageBatch.state.tabUrl).hostname : '';
    byId('accessPanel').hidden = false;
  });
  document.addEventListener('imagebatch:scanned', () => { byId('accessPanel').hidden = true; });

  async function allow(request) {
    try {
      if (await request()) ImageBatch.rescan();
    } catch (error) { ImageBatch.showMessage(error.message); }
    updateStatus();
  }
  byId('accessAllowSite').addEventListener('click', () => allow(() => SiteAccess.request([ImageBatch.state.tabUrl])));
  byId('accessAllowAll').addEventListener('click', () => allow(SiteAccess.requestAll));

  // In the side panel a click on the toolbar icon gives access to the current tab.
  chrome.runtime.onMessage.addListener((message, sender) => {
    if (sender.tab || !message || message.type !== 'imgdl_activated') return false;
    if (message.tabId === ImageBatch.state.tabId && !byId('accessPanel').hidden) ImageBatch.rescan();
    return false;
  });

  // --- preferences ------------------------------------------------------------------

  async function updateStatus() {
    const hasAll = await SiteAccess.hasAll();
    const { origins = [] } = await chrome.permissions.getAll();
    byId('accessStatus').textContent = hasAll ? 'Site access: all websites.'
      : 'Site access: the page you open it on' + (origins.length ? ', and ' + origins.length + ' approved.' : ' only.');
    byId('accessPrefAll').hidden = hasAll;
    byId('accessPrefNone').hidden = !origins.length;
  }
  byId('accessPrefAll').addEventListener('click', () => allow(SiteAccess.requestAll));
  byId('accessPrefNone').addEventListener('click', async () => {
    const isRemoved = await SiteAccess.removeAll();
    ImageBatch.showMessage(isRemoved ? 'Access to all websites was removed.' : 'Access could not be removed.');
    updateStatus();
  });
  byId('showPrefs').addEventListener('click', updateStatus);

  // --- before a download ---------------------------------------------------------------

  const isConverted = (url, options) => !!options.convertFrom &&
    (options.convertFrom === 'ALL' || options.convertFrom === ImageBatch.getExtension(url));
  const isChanged = (url, options) => isConverted(url, options) || options.maxSize > 0 || options.metadata === 'remove';

  /** Plain downloads go through the browser and need no access, unless the name has no file type. */
  function urlsToRead(urls, options) {
    if (options.downloadAsZip || options.saveTo === 'folder') return urls;
    return urls.filter(url => isChanged(url, options) || !ImageBatch.hasKnownType(url));
  }

  async function prepareFolder(options) {
    if (options.saveTo !== 'folder') return true;
    if (await SaveFolder.request()) return true;
    if (await SaveFolder.chosen()) throw new Error('The browser did not allow saving into your folder. Click Download again, or choose another folder.');
    chooseFolder();
    return false;
  }

  async function findCredentials(urls, options) {
    const changed = urls.filter(url => isChanged(url, options));
    if (!changed.length) return [];
    const found = await ImageBatch.mapWithConcurrency(changed, CREDENTIAL_CONCURRENCY,
      async url => (await ImageTrust.inspect(url)).credentials && url);
    return found.filter(Boolean);
  }

  function askAboutCredentials(count) {
    const dialog = byId('credentialsDialog');
    byId('credentialsCount').textContent = count === 1 ? '1 image carries' : count + ' images carry';
    dialog.returnValue = '';
    dialog.showModal();
    return new Promise(resolve => dialog.addEventListener('close', () => resolve(dialog.returnValue), { once: true }));
  }

  /**
   * @param {string[]} urls
   * @param {object} options
   * @returns {Promise<?{keepOriginals: Set<string>}>} null when the user cancelled
   */
  async function run(urls, options) {
    // First, while the click still allows the browser to show its question.
    const isAllowed = await SiteAccess.request(urlsToRead(urls, options));
    if (!isAllowed && (options.downloadAsZip || options.saveTo === 'folder')) {
      throw new Error('Saving this way needs access to the websites that host the images.');
    }
    if (!isAllowed) ImageBatch.showMessage('Without access, images that cannot be read are saved unchanged.');
    if (!await prepareFolder(options)) return null;
    const signed = isAllowed ? await findCredentials(urls, options) : [];
    if (!signed.length) return { keepOriginals: new Set() };
    const answer = await askAboutCredentials(signed.length);
    if (answer === 'keep') return { keepOriginals: new Set(signed) };
    return answer === 'convert' ? { keepOriginals: new Set() } : null;
  }

  globalThis.DownloadChecks = { run, prepareFolder };

  // --- folder ------------------------------------------------------------------------------

  function chooseFolder() {
    chrome.tabs.create({ url: chrome.runtime.getURL('saveFolder.html') });
  }

  async function showFolder() {
    const handle = await SaveFolder.chosen();
    byId('folderRow').hidden = byId('saveTo').value !== 'folder';
    byId('folderName').textContent = handle ? handle.name : 'No folder chosen';
  }
  const refreshFolder = () => showFolder().catch(error => ImageBatch.showMessage('The saved folder could not be read: ' + error.message));
  byId('saveToRow').hidden = !SaveFolder.isSupported;
  byId('saveTo').addEventListener('change', refreshFolder);
  byId('folderChange').addEventListener('click', chooseFolder);
  document.addEventListener('imagebatch:options', refreshFolder);
  window.addEventListener('focus', refreshFolder);
})();
