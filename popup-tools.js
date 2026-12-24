/*
 * popup-tools.js — the Tools menu (auto-scroll, other tabs, pasted URLs,
 * near-duplicates, manifest export), file sizes, and keyboard access to the
 * filter menus.
 */
(function () {
  'use strict';

  const NETWORK_CONCURRENCY = 6;
  const SIZE_TIMEOUT_MS = 10000;
  const KB = 1024;
  const byId = id => document.getElementById(id);
  const plural = (count, word) => count + ' ' + word + (count === 1 ? '' : 's');
  const say = message => ImageBatch.showMessage(message);

  function closeMenus() {
    document.querySelectorAll('.filters .selectMenu').forEach(menu => menu.classList.remove('--active'));
    document.querySelectorAll('.filters > div').forEach(host => ImageBatch.setExpanded(host, false));
  }

  function setBusy(message, onStop) {
    byId('toolProgress').hidden = !message;
    byId('toolProgressText').textContent = message || '';
    byId('toolProgressStop').hidden = !onStop;
    byId('toolProgressStop').onclick = onStop || null;
  }

  // --- auto-scroll ------------------------------------------------------------

  /** The side panel follows the active tab, so a slow tool can outlive its page. */
  function rememberPage() {
    const { scrapeId, tabId, tabTitle, tabUrl } = ImageBatch.state;
    return {
      tab: { id: tabId, title: tabTitle, url: tabUrl },
      ensureSame() {
        if (ImageBatch.state.scrapeId !== scrapeId) throw new Error('the page changed in the meantime');
      }
    };
  }

  async function autoScroll() {
    const page = rememberPage();
    const target = { tabId: page.tab.id };
    setBusy('Scrolling the page to load more images…', () => {
      chrome.scripting.executeScript({ target, func: () => globalThis.__idbAutoScroll.stop() });
    });
    try {
      await chrome.scripting.executeScript({ target, files: ['autoScroll.js'] });
      const [scrolled] = await chrome.scripting.executeScript({ target, func: () => globalThis.__idbAutoScroll.start({}) });
      const passed = (scrolled && scrolled.result) || { images: [], reason: 'end' };
      const found = await scanTab(page.tab);
      page.ensureSame();
      const known = new Set(found.flatMap(image => [image.url, image.original]));
      const origin = { pageTitle: page.tab.title, pageUrl: page.tab.url };
      const passedBy = passed.images.filter(url => !known.has(url)).map(url => ({ ...origin, url }));
      const added = ImageBatch.addImages([...found, ...passedBy]);
      say(plural(added, 'new image') + ' found.' + (passed.reason === 'limit' ? ' Scroll limit reached; run it again for more.' : ''));
    } catch (error) {
      say('Could not scroll this page: ' + error.message);
    } finally {
      setBusy('');
    }
  }

  // --- scanning tabs ------------------------------------------------------------

  async function scanTab(tab) {
    const frames = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: ImageBatch.state._prefAllFrames }, files: ['imageScraper.js']
    });
    return frames.filter(frame => frame.result && frame.result.images).flatMap(({ result }) => {
      const originals = Object.fromEntries((result.aliases || []).map(alias => [alias.url, alias.original]));
      return result.images.map(url => ({
        url, original: originals[url] || url, alt: (result.alts || {})[originals[url] || url] || '',
        pageTitle: tab.title || '', pageUrl: tab.url || ''
      }));
    });
  }

  async function scanSelectedTabs() {
    const page = rememberPage();
    const selected = await chrome.tabs.query({ highlighted: true, currentWindow: true });
    const others = selected.filter(tab => tab.id !== ImageBatch.state.tabId);
    if (!others.length) {
      say('Select more tabs first: Ctrl-click (⌘-click on Mac) them in the tab strip.');
      return;
    }
    // Addresses of tabs without access are hidden, so ask for all sites then.
    if (others.every(tab => tab.url)) await SiteAccess.require(others.map(tab => tab.url));
    else if (!await SiteAccess.requestAll()) throw new Error('Scanning other tabs needs access to their websites.');
    setBusy('Scanning ' + plural(others.length, 'more tab') + '…');
    const results = await Promise.allSettled(others.map(scanTab));
    setBusy('');
    page.ensureSame();
    const added = ImageBatch.addImages(results.filter(r => r.status === 'fulfilled').flatMap(r => r.value));
    const failed = results.filter(r => r.status === 'rejected').length;
    say(plural(added, 'image') + ' added.' + (failed ? ' ' + plural(failed, 'tab') + ' could not be scanned.' : ''));
  }

  // --- pasted URLs -----------------------------------------------------------------

  function addPastedUrls() {
    const { urls, rejected } = FilterTools.parseUrlList(byId('urlListInput').value);
    const added = ImageBatch.addImages(urls.map(url => ({ url })));
    byId('urlListDialog').close();
    byId('urlListInput').value = '';
    say(plural(added, 'image') + ' added.' + (rejected ? ' ' + plural(rejected, 'entry').replace('entrys', 'entries') + ' ignored: not a web address.' : ''));
  }

  // --- near-duplicates ----------------------------------------------------------------

  async function selectWithoutDuplicates() {
    const visible = ImageBatch.getVisible();
    if (!visible.length) return;
    const page = rememberPage();
    await SiteAccess.require(visible.map(image => image.url));
    let checked = 0;
    const fingerprints = await ImageBatch.mapWithConcurrency(visible, NETWORK_CONCURRENCY, async image => {
      setBusy('Comparing images… ' + (++checked) + ' of ' + visible.length);
      const blob = await ImageBatch.fetchBlob(image.url);
      return { ...await ImageProcess.fingerprintBlob(blob), url: image.url };
    });
    setBusy('');
    page.ensureSame();
    const comparable = fingerprints.filter(Boolean);
    const redundant = new Set(ImageProcess.findRedundantCopies(comparable));
    ImageBatch.selectOnly(visible.map(image => image.url).filter(url => !redundant.has(url)));
    const unread = visible.length - comparable.length;
    say(redundant.size
      ? plural(redundant.size, 'smaller copy').replace('copys', 'copies') + ' left out; the rest are selected.'
      : 'No near-duplicates found.' + (unread ? ' ' + plural(unread, 'image') + ' could not be compared.' : ''));
  }

  // --- file sizes -----------------------------------------------------------------------

  async function fetchByteSize(image) {
    if (image.url.startsWith('data:')) {
      const data = image.url.slice(image.url.indexOf(',') + 1);
      return Math.floor(data.length * 3 / 4);
    }
    const response = await fetch(image.url, { method: 'HEAD', signal: AbortSignal.timeout(SIZE_TIMEOUT_MS) });
    const length = Number(response.headers.get('content-length'));
    return response.ok && length > 0 ? length : null;
  }

  /** Runs only when a size filter, sort or export needs it: one request per image. */
  async function loadFileSizes() {
    const unknown = ImageBatch.state.allImages.filter(image => image.bytes === undefined);
    if (!unknown.length) return;
    // Without a click this resolves to false, and sizes simply stay unknown.
    await SiteAccess.request(unknown.map(image => image.url)).catch(() => false);
    setBusy('Checking file sizes…');
    await ImageBatch.mapWithConcurrency(unknown, NETWORK_CONCURRENCY, async image => {
      image.bytes = null;
      image.bytes = await fetchByteSize(image);
    });
    setBusy('');
    ImageBatch.renderImages();
  }

  // --- manifest ------------------------------------------------------------------------------

  function saveFile(content, type, name) {
    const url = URL.createObjectURL(new Blob([content], { type }));
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function exportManifest(format) {
    const urls = ImageBatch.getUrls();
    if (!urls.length) { say('There are no images to export.'); return; }
    await loadFileSizes();
    const byUrl = new Map(ImageBatch.state.allImages.map(image => [image.url, image]));
    const rows = urls.map(url => byUrl.get(url)).filter(Boolean).map((image, i) => ({
      index: i + 1,
      filename: image.url.startsWith('data:') ? '' : decodeName(image.url),
      url: image.url.startsWith('data:') ? 'embedded in page' : image.url,
      alt: image.alt || '', width: image.w || null, height: image.h || null,
      type: ImageBatch.getExtension(image.url), bytes: image.bytes == null ? null : image.bytes,
      pageTitle: image.pageTitle || '', pageUrl: image.pageUrl || '',
      ...ImageTrust.columns(image), caption: image.aiCaption || '', group: image.group || '', text: image.aiText || ''
    }));
    if (format === 'csv') saveFile('\ufeff' + FilterTools.toCsv(rows), 'text/csv', 'images.csv');
    else saveFile(JSON.stringify(rows, null, 2), 'application/json', 'images.json');
    say(plural(rows.length, 'image') + ' listed in images.' + format + '.');
  }

  function decodeName(url) {
    const name = new URL(url).pathname.split('/').pop();
    try { return decodeURIComponent(name); } catch (error) { return name; }
  }

  // --- wiring -------------------------------------------------------------------------------------

  const ACTIONS = {
    autoscroll: autoScroll,
    tabs: scanSelectedTabs,
    paste: () => byId('urlListDialog').showModal(),
    duplicates: selectWithoutDuplicates,
    csv: () => exportManifest('csv'),
    json: () => exportManifest('json')
  };
  /** Shared with the other tool modules, which add their actions here. */
  globalThis.PopupTools = {
    say, plural, setBusy, rememberPage, scanTab, saveFile, NETWORK_CONCURRENCY,
    isRunning: () => isRunning,
    register: actions => Object.assign(ACTIONS, actions)
  };
  // Two tools at once would hide each other's progress and Stop button.
  let isRunning = false;
  document.querySelectorAll('[data-tool]').forEach(item => {
    item.addEventListener('click', async () => {
      closeMenus();
      if (isRunning || !byId('toolProgress').hidden) { say('Another tool is still running.'); return; }
      isRunning = true;
      try {
        await ACTIONS[item.dataset.tool]();
      } catch (error) {
        setBusy('');
        say(error.message || 'That did not work.');
      } finally {
        isRunning = false;
      }
    });
  });
  byId('urlListAdd').addEventListener('click', addPastedUrls);
  byId('urlListCancel').addEventListener('click', () => byId('urlListDialog').close());

  const applyFilters = () => { ImageBatch.renderImages(); ImageBatch.showClearFilters(); };
  byId('hideicons').addEventListener('change', event => {
    ImageBatch.state.filters.hideIcons = event.target.checked;
    applyFilters();
  });
  byId('minkbinput').addEventListener('change', event => {
    ImageBatch.state.filters.minBytes = Math.max(0, Number(event.target.value) || 0) * KB;
    applyFilters();
    if (ImageBatch.state.filters.minBytes) loadFileSizes();
  });
  document.querySelector('[sortconf="bytes"]').addEventListener('click', loadFileSizes);
  document.addEventListener('imagebatch:scanned', () => {
    if (ImageBatch.state.filters.minBytes || ImageBatch.state.filters.sort === 'bytes') loadFileSizes();
  });

  byId('filterbyurlinput').addEventListener('input', event => {
    const { error } = FilterTools.parseQuery(event.target.value);
    event.target.setAttribute('aria-invalid', String(!!error));
    byId('queryHint').textContent = error || byId('queryHint').dataset.hint;
  });

})();
