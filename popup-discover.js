/*
 * popup-discover.js — more ways to find images: live updates, picking on the
 * page, following gallery links and following "next page" links.
 */
(function () {
  'use strict';

  const PICKS_KEY = 'imgdl_picks';
  const MAX_GALLERY_PAGES = 60;
  const MAX_NEXT_PAGES = 15;
  const CRAWL_CONCURRENCY = 3;
  const PAGE_TIMEOUT_MS = 20000;
  const { say, plural, setBusy, rememberPage, scanTab } = PopupTools;
  const byId = id => document.getElementById(id);

  // --- reading other pages ---------------------------------------------------------

  /** Decode with the character set the server names, so that titles and alt texts stay readable. */
  async function readText(response) {
    const [, charset] = (response.headers.get('content-type') || '').match(/charset\s*=\s*"?([\w-]+)/i) || [];
    const bytes = await response.arrayBuffer();
    try { return new TextDecoder(charset || 'utf-8').decode(bytes); } catch (error) { return new TextDecoder().decode(bytes); }
  }

  async function loadPage(address, signal) {
    const options = { signal: AbortSignal.any([signal, AbortSignal.timeout(PAGE_TIMEOUT_MS)]) };
    // A redirect could lead to another website, so it is never followed with the user's sign-in.
    const response = await fetch(address, { ...options, credentials: 'include', redirect: 'error' })
      .catch(error => { if (signal.aborted) throw error; return fetch(address, { ...options, credentials: 'omit' }); });
    if (!response.ok || !/html/i.test(response.headers.get('content-type') || '')) throw new Error('not a readable page');
    if (new URL(response.url).origin !== new URL(address).origin) throw new Error('the page moved to another site');
    return { doc: new DOMParser().parseFromString(await readText(response), 'text/html'), address: response.url };
  }

  async function linksOnPage(tabId) {
    const target = { tabId };
    await chrome.scripting.executeScript({ target, files: ['pageCrawler.js'] });
    const [found] = await chrome.scripting.executeScript({ target, func: () => PageCrawler.findLinks(document, location.href) });
    return (found && found.result) || { gallery: [], next: '' };
  }

  function addPages(pages) {
    return ImageBatch.addImages(PageCrawler.dropRepeated(pages).flatMap(page =>
      page.images.map(image => ({ ...image, pageTitle: page.title, pageUrl: page.address }))));
  }

  /** Runs `work` with a Stop button; stopping keeps what was found so far. */
  async function crawl(work) {
    const page = rememberPage();
    // Only pages of this website are opened. Asked first: Firefox wants it right after the click.
    await SiteAccess.require([ImageBatch.state.tabUrl]);
    const links = await linksOnPage(page.tab.id);
    const stop = new AbortController();
    try {
      const { pages, failed } = await work(links, stop);
      page.ensureSame();
      const added = addPages(pages);
      say(plural(added, 'new image') + ' found on ' + plural(pages.length, 'page') + '.' + (failed ? ' ' + plural(failed, 'page') + ' could not be read.' : ''));
    } finally {
      setBusy('');
    }
  }

  const followGallery = () => crawl(async ({ gallery }, stop) => {
    if (!gallery.length) throw new Error('No linked gallery pages were found here.');
    const addresses = gallery.slice(0, MAX_GALLERY_PAGES);
    let read = 0;
    const results = await ImageBatch.mapWithConcurrency(addresses, CRAWL_CONCURRENCY, async address => {
      if (stop.signal.aborted) return null;
      setBusy('Reading linked pages… ' + (++read) + ' of ' + addresses.length, () => stop.abort());
      const page = await loadPage(address, stop.signal);
      return { ...PageCrawler.findImages(page.doc, page.address), address: page.address };
    });
    const pages = results.filter(Boolean);
    return { pages, failed: stop.signal.aborted ? 0 : addresses.length - pages.length };
  });

  const followNext = () => crawl(async ({ next }, stop) => {
    if (!next) throw new Error('No "next page" link was found here.');
    const pages = [];
    const visited = new Set([ImageBatch.state.tabUrl]);
    let failed = 0;
    for (let address = next; address && !visited.has(address) && pages.length < MAX_NEXT_PAGES && !stop.signal.aborted;) {
      visited.add(address);
      setBusy('Reading next page ' + (pages.length + 1) + '…', () => stop.abort());
      try {
        const page = await loadPage(address, stop.signal);
        pages.push({ ...PageCrawler.findImages(page.doc, page.address), address: page.address });
        address = PageCrawler.findLinks(page.doc, page.address).next;
      } catch (error) {
        if (!stop.signal.aborted) failed++;
        address = '';
      }
    }
    return { pages, failed };
  });

  // --- live updates ------------------------------------------------------------------

  let livePort = null;
  let isLive = false;
  let isUpdating = false;
  let updateAgain = false;

  async function update() {
    if (isUpdating) { updateAgain = true; return; }
    isUpdating = true;
    try {
      const page = rememberPage();
      // A changing canvas would be a new image every time.
      await chrome.scripting.executeScript({
        target: { tabId: page.tab.id, allFrames: ImageBatch.state._prefAllFrames }, func: () => { globalThis.__idbSkipEmbedded = true; }
      });
      const found = await scanTab(page.tab);
      page.ensureSame();
      ImageBatch.addImages(found);
    } catch (error) {
      // The page is being replaced; the scan of the new page starts over.
    } finally {
      isUpdating = false;
      if (updateAgain) { updateAgain = false; update(); }
    }
  }

  async function connectLive() {
    if (livePort) livePort.disconnect();
    livePort = null;
    if (!isLive) return;
    const { tabId } = ImageBatch.state;
    await chrome.scripting.executeScript({ target: { tabId }, files: ['liveWatch.js'] });
    if (!isLive || tabId !== ImageBatch.state.tabId) return;
    livePort = chrome.tabs.connect(tabId, { name: 'imgdl_live', frameId: 0 });
    livePort.onMessage.addListener(update);
  }

  async function toggleLive() {
    isLive = !isLive;
    document.querySelector('[data-tool="live"]').setAttribute('aria-pressed', String(isLive));
    byId('liveBadge').hidden = !isLive;
    await connectLive();
    say(isLive ? 'Live updates are on while this window is open.' : 'Live updates are off.');
  }

  // --- picking on the page ----------------------------------------------------------------

  async function pick() {
    await chrome.scripting.executeScript({ target: { tabId: ImageBatch.state.tabId }, files: ['pagePicker.js'] });
    if (ImageBatch.state.isSidePanel) say('Click images on the page to select them.');
    else window.close();
  }

  const withoutHash = address => String(address).split('#')[0];

  function applyPicks(picks) {
    const { state } = ImageBatch;
    if (!picks || picks.tabId !== state.tabId || !Array.isArray(picks.urls)) return;
    // The tab may show another page by now.
    if (withoutHash(picks.pageUrl) !== withoutHash(state.tabUrl)) return;
    const wanted = new Set(picks.urls);
    ImageBatch.addImages(picks.urls.filter(url => !state.allImages.some(image => image.url === url || image.original === url))
      .map(url => ({ url, pageTitle: state.tabTitle, pageUrl: state.tabUrl })));
    ImageBatch.selectOnly(state.allImages.filter(image => wanted.has(image.url) || wanted.has(image.original)).map(image => image.url));
  }

  document.addEventListener('imagebatch:scanned', async () => {
    connectLive().catch(() => { livePort = null; });
    const { [PICKS_KEY]: picks } = await chrome.storage.session.get(PICKS_KEY);
    if (!picks || picks.tabId !== ImageBatch.state.tabId) return;
    applyPicks(picks);
    // Picks are used once; a side panel that stays open follows them below.
    chrome.storage.session.remove(PICKS_KEY);
    chrome.action.setBadgeText({ tabId: picks.tabId, text: '' });
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && changes[PICKS_KEY] && ImageBatch.state.isSidePanel) applyPicks(changes[PICKS_KEY].newValue);
  });

  PopupTools.register({ live: toggleLive, pick, gallery: followGallery, next: followNext });
})();
