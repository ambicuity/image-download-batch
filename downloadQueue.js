/*
 * downloadQueue.js — batch downloads, run by the service worker so a batch
 * keeps going after the popup closes.
 *
 * Status lives in chrome.storage.session and is restored when Chrome restarts
 * the worker. Large data: URLs exceed that storage's quota, so their bytes are
 * kept in IndexedDB until the item finishes.
 */
(function () {
  'use strict';

  const STATE_KEY = 'imgdl_queueState';
  const SUMMARY_KEY = 'imgdl_queueSummary';
  const HISTORY_KEY = 'imgdl_history';
  const CONCURRENCY = 4;
  const HISTORY_LIMIT = 20000;
  const PERSIST_DELAY_MS = 150;
  const FETCH_TIMEOUT_MS = 60000;
  const EMBEDDED_LABEL_LENGTH = 64;
  const MAX_REPORTED_NOTES = 3;
  // Chrome stops a worker after 30 idle seconds, even during a fetch.
  const KEEP_ALIVE_MS = 20000;
  const MAX_REPORTED_FAILURES = 100;
  const UNFINISHED = ['queued', 'active'];
  const PAYLOAD_DB = 'imgdl_queue';
  const PAYLOAD_STORE = 'payloads';

  const EMPTY_STATE = { paused: false, nextId: 1, items: [], batches: {} };
  let state = EMPTY_STATE;
  let history = null;
  let persistTimer = null;
  let ready = null;
  let commandChain = Promise.resolve();
  // Incognito images must never touch the disk.
  let privatePayloads = new Map();

  // --- storage ------------------------------------------------------------

  function storageGet(area, key) {
    return new Promise(resolve => area.get(key, found => resolve(found && found[key])));
  }

  function storageSet(area, values) {
    return new Promise((resolve, reject) => area.set(values, () => {
      const error = chrome.runtime.lastError;
      if (error) reject(new Error(error.message)); else resolve();
    }));
  }

  function withPayloads(mode, action) {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open(PAYLOAD_DB, 1);
      open.onupgradeneeded = () => open.result.createObjectStore(PAYLOAD_STORE);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const transaction = db.transaction(PAYLOAD_STORE, mode);
        const request = action(transaction.objectStore(PAYLOAD_STORE));
        transaction.oncomplete = () => { db.close(); resolve(request.result); };
        transaction.onerror = () => { db.close(); reject(transaction.error); };
        transaction.onabort = () => { db.close(); reject(transaction.error); };
      };
    });
  }

  async function storePayloads(payloads, incognito) {
    if (!payloads.length) return;
    if (incognito) privatePayloads = new Map([...privatePayloads, ...payloads]);
    else {
      await withPayloads('readwrite', store => {
        payloads.forEach(([id, url]) => store.put(url, id));
        return store.count();
      });
    }
  }

  function clearPayloads() {
    privatePayloads = new Map();
    return withPayloads('readwrite', store => store.clear());
  }

  function summarize(current) {
    const count = status => current.items.filter(item => item.status === status).length;
    return {
      paused: current.paused,
      total: current.items.length,
      queued: count('queued'), active: count('active'), done: count('done'),
      failed: count('failed'), skipped: count('skipped'), cancelled: count('cancelled'),
      unconverted: current.items.filter(item => item.note).length,
      notes: [...new Set(current.items.map(item => item.note).filter(Boolean))].slice(0, MAX_REPORTED_NOTES),
      failures: current.items.filter(item => item.status === 'failed').slice(0, MAX_REPORTED_FAILURES)
        .map(item => ({ url: item.sourceUrl.slice(0, 300), error: item.error }))
    };
  }

  function persist() {
    persistTimer = null;
    storageSet(chrome.storage.session, { [STATE_KEY]: state, [SUMMARY_KEY]: summarize(state) })
      .catch(error => console.error('Could not save the download queue:', error));
  }

  function setState(changes) {
    state = { ...state, ...changes };
    if (persistTimer === null) persistTimer = setTimeout(persist, PERSIST_DELAY_MS);
  }

  function patchItem(id, changes) {
    setState({ items: state.items.map(item => (item.id === id ? { ...item, ...changes } : item)) });
  }

  // --- history ------------------------------------------------------------

  async function loadHistory() {
    if (!history) {
      const stored = await storageGet(chrome.storage.local, HISTORY_KEY);
      history = history || new Set(Array.isArray(stored) ? stored : []);
    }
    return history;
  }

  async function remember(key) {
    // Only a hash is stored, so the history does not reveal what was saved.
    await loadHistory();
    // Read `history` after the wait: downloads that finish together must not
    // overwrite each other's entry.
    history = new Set([...history, key].slice(-HISTORY_LIMIT));
    await storageSet(chrome.storage.local, { [HISTORY_KEY]: [...history] });
  }

  function clearHistory() {
    history = new Set();
    return storageSet(chrome.storage.local, { [HISTORY_KEY]: [] });
  }

  // --- running one item ----------------------------------------------------

  function finish(id, changes) {
    const item = state.items.find(entry => entry.id === id);
    if (!item || item.status !== 'active') return;
    patchItem(id, changes);
    if (changes.status === 'done') {
      const options = state.batches[item.batch] || {};
      if (options.skipDownloaded && !options.incognito) {
        remember(item.key).catch(error => console.error('Could not save download history:', error));
      }
    }
    pump();
  }

  async function readUrl(item) {
    if (item.url) return item.url;
    const url = privatePayloads.get(item.id) || await withPayloads('readonly', store => store.get(item.id));
    if (!url) throw new Error('The image data is no longer available.');
    return url;
  }

  /**
   * Fetch and process one image; falls back to the original file, with a note.
   * @returns {Promise<{url: string, blob?: Blob, note: string}>} blob is set once the image was fetched
   */
  async function prepare(url, item, options, needsBlob) {
    const changes = !item.keepOriginal && (item.format || options.maxSize || options.metadata === 'remove');
    if (!changes && !needsBlob) return { url, note: '' };
    const keepAlive = setInterval(() => chrome.runtime.getPlatformInfo(() => undefined), KEEP_ALIVE_MS);
    try {
      const response = await fetch(url, { credentials: 'include', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!response.ok) throw new Error('the server answered HTTP ' + response.status);
      const source = await response.blob();
      if (!changes) return { url, blob: source, note: '' };
      const { blob, note } = await ImageProcess.processImage(source, { ...options, format: item.format });
      if (blob === source) return { url, blob, note };
      // Only the start is read for naming when the bytes go to a folder.
      return { url: needsBlob ? 'data:' + blob.type + ';base64,' : await ImageProcess.blobToDataUrl(blob), blob, note };
    } catch (error) {
      return { url, note: 'Saved in its original format: ' + error.message };
    } finally {
      clearInterval(keepAlive);
    }
  }

  function isActive(id) {
    return state.items.some(item => item.id === id && item.status === 'active');
  }

  function cancelDownload(downloadId) {
    chrome.downloads.cancel(downloadId, () => void chrome.runtime.lastError);
  }

  function applyDownloadState(itemId, download) {
    if (!download || download.state === 'interrupted') {
      finish(itemId, { status: 'failed', error: (download && download.error) || 'The download was removed.' });
    } else if (download.state === 'complete') finish(itemId, { status: 'done' });
  }

  /** Small files can finish before their id is known, so ask instead of waiting. */
  function checkDownload(itemId, downloadId) {
    if (!chrome.downloads.search) return;
    chrome.downloads.search({ id: downloadId }, found => applyDownloadState(itemId, found && found[0]));
  }

  async function run(item) {
    const options = state.batches[item.batch] || {};
    try {
      if (options.skipDownloaded && (await loadHistory()).has(item.key)) {
        finish(item.id, { status: 'skipped' });
        return;
      }
      const folder = options.saveTo === 'folder' ? await SaveFolder.open().catch(() => null) : null;
      const prepared = await prepare(await readUrl(item), item, options, !!folder);
      const name = await resolveFinalName(item.sourceUrl, prepared.url);
      const filename = shapeDownloadFilename({
        originalName: name, url: item.sourceUrl, index: item.index, options, meta: item.meta
      });
      // Cancelled while the image was being fetched or converted.
      if (!isActive(item.id)) return;
      if (folder && prepared.blob) {
        await SaveFolder.write(folder, filename, prepared.blob);
        patchItem(item.id, { note: prepared.note });
        finish(item.id, { status: 'done' });
        return;
      }
      const missed = folder ? 'the image could not be read' : 'the browser needs your permission again';
      const note = options.saveTo === 'folder' ? 'Saved in Downloads instead of your folder: ' + missed + '.' : prepared.note;
      const downloadId = await startDownload(prepared.url, filename);
      if (!isActive(item.id)) { cancelDownload(downloadId); return; }
      patchItem(item.id, { downloadId, note });
      checkDownload(item.id, downloadId);
    } catch (error) {
      finish(item.id, { status: 'failed', error: error.message || 'Download failed.' });
    }
  }

  function pump() {
    if (state.paused) return;
    const active = state.items.filter(item => item.status === 'active').length;
    const next = state.items.filter(item => item.status === 'queued').slice(0, Math.max(0, CONCURRENCY - active));
    next.forEach(item => {
      patchItem(item.id, { status: 'active' });
      run(item);
    });
    if (!next.length && !active) releasePayloads();
  }

  /** Failed items keep their bytes so they can still be retried. */
  function releasePayloads() {
    const finished = state.items.filter(item => item.payload && item.status !== 'failed' && item.status !== 'queued');
    if (!finished.length) return;
    setState({ items: state.items.map(item => (finished.includes(item) ? { ...item, payload: false } : item)) });
    const ids = finished.map(item => item.id);
    privatePayloads = new Map([...privatePayloads].filter(([id]) => !ids.includes(id)));
    withPayloads('readwrite', store => { ids.forEach(id => store.delete(id)); return store.count(); })
      .catch(error => console.error('Could not free queue storage:', error));
  }

  // --- commands -------------------------------------------------------------

  async function restore() {
    const saved = await storageGet(chrome.storage.session, STATE_KEY);
    if (!saved || !Array.isArray(saved.items)) {
      // A new browser session: drop image data an earlier one left behind.
      await clearPayloads();
      return;
    }
    state = {
      ...saved,
      items: saved.items.map(item => (item.status === 'active' && item.downloadId === undefined
        ? { ...item, status: 'queued' } : item))
    };
    state.items.filter(item => item.status === 'active').forEach(item => checkDownload(item.id, item.downloadId));
    pump();
  }

  function whenReady() {
    if (!ready) ready = restore().catch(error => console.error('Could not restore the download queue:', error));
    return ready;
  }

  /** Run commands one after another: storing payloads is async. */
  function serialize(command) {
    const result = commandChain.then(whenReady).then(command);
    commandChain = result.catch(() => undefined);
    return result;
  }

  /**
   * @param {Array<{url: string, sourceUrl?: string, index: number, format?: string, meta?: object}>} entries
   * @param {object} options — naming, quality, maxSize, skipDownloaded, incognito
   * @param {boolean} [continues] — these entries belong to the batch sent just before
   */
  function enqueueDownloads(entries, options, continues) {
    return serialize(() => addBatch(entries, options || {}, !!continues));
  }

  function toItem(entry, id, batch) {
    const source = entry.sourceUrl || entry.url;
    const isEmbedded = source.startsWith('data:');
    const key = hashUrl(source);
    return {
      id, batch, status: 'queued', index: entry.index, format: entry.format || '', key,
      keepOriginal: !!entry.keepOriginal,
      url: entry.url.startsWith('data:') ? '' : entry.url,
      payload: entry.url.startsWith('data:'),
      // Only the type of an embedded image matters here, not its bytes.
      sourceUrl: isEmbedded ? source.slice(0, EMBEDDED_LABEL_LENGTH) : source,
      meta: { ...entry.meta, ...(isEmbedded ? { hash: key.slice(-8) } : {}) }
    };
  }

  async function addBatch(entries, options, continues) {
    // A finished batch is replaced by the next one; a running one is extended.
    const replaces = !continues && !state.items.some(item => UNFINISHED.includes(item.status));
    const { nextId } = state;
    const batch = String(nextId);
    const items = entries.map((entry, i) => toItem(entry, nextId + i, batch));
    if (replaces) await clearPayloads();
    await storePayloads(items.filter(item => item.payload)
      .map(item => [item.id, entries[item.id - nextId].url]), options.incognito);
    const base = replaces ? { ...EMPTY_STATE } : state;
    setState({
      ...base, nextId: nextId + items.length,
      items: [...base.items, ...items], batches: { ...base.batches, [batch]: options }
    });
    pump();
    return summarize(state);
  }

  function cancelAll() {
    state.items.filter(item => item.status === 'active' && item.downloadId !== undefined)
      .forEach(item => cancelDownload(item.downloadId));
    setState({
      paused: false,
      items: state.items.map(item => (UNFINISHED.includes(item.status) ? { ...item, status: 'cancelled' } : item))
    });
    releasePayloads();
  }

  function retryFailed() {
    setState({
      paused: false,
      items: state.items.map(item => (item.status === 'failed'
        ? { ...item, status: 'queued', error: '', downloadId: undefined } : item))
    });
    pump();
  }

  const COMMANDS = {
    queueAdd: message => addBatch(message.items, message.options || {}, !!message.continues),
    queuePause: () => setState({ paused: true }),
    queueResume: () => { setState({ paused: false }); pump(); },
    queueCancel: cancelAll,
    queueRetry: retryFailed,
    queueStatus: () => undefined,
    historyClear: clearHistory
  };

  function onMessage(message, sender, sendResponse) {
    if (!message || !Object.hasOwn(COMMANDS, message.msg)) return false;
    // Content scripts run inside web pages and must not control downloads.
    if (sender.tab && !String(sender.url || '').startsWith(chrome.runtime.getURL(''))) return false;
    serialize(() => COMMANDS[message.msg](message))
      .then(() => sendResponse({ success: true, summary: summarize(state) }))
      .catch(error => sendResponse({ success: false, error: error.message }));
    return true;
  }

  function onDownloadChanged(delta) {
    if (!delta.state) return;
    whenReady().then(() => {
      const item = state.items.find(entry => entry.downloadId === delta.id);
      if (!item) return;
      applyDownloadState(item.id, { state: delta.state.current, error: delta.error && delta.error.current });
    });
  }

  if (chrome.runtime.onMessage) chrome.runtime.onMessage.addListener(onMessage);
  if (chrome.downloads.onChanged) chrome.downloads.onChanged.addListener(onDownloadChanged);

  // A restarted worker has to pick an unfinished batch up by itself.
  whenReady();

  globalThis.enqueueDownloads = enqueueDownloads;
})();
