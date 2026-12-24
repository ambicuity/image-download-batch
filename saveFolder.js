/*
 * saveFolder.js — saving into a folder the user picked, instead of Downloads.
 * Shared by the popup and the worker. The browser keeps the permission, not
 * the extension, and may ask for it again.
 */
(function () {
  'use strict';

  const DB_NAME = 'imgdl_folder';
  const STORE = 'handles';
  const KEY = 'folder';
  const WRITABLE = { mode: 'readwrite' };

  function withStore(mode, use) {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open(DB_NAME, 1);
      open.onupgradeneeded = () => open.result.createObjectStore(STORE);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const transaction = db.transaction(STORE, mode);
        const request = use(transaction.objectStore(STORE));
        transaction.oncomplete = () => { db.close(); resolve(request.result); };
        transaction.onabort = () => { db.close(); reject(transaction.error); };
      };
    });
  }

  const remember = handle => withStore('readwrite', store => store.put(handle, KEY));
  const forget = () => withStore('readwrite', store => store.delete(KEY));
  const chosen = () => withStore('readonly', store => store.get(KEY));

  /** The folder when it may be written to now, else null. */
  async function open() {
    const handle = await chosen();
    return handle && await handle.queryPermission(WRITABLE) === 'granted' ? handle : null;
  }

  /** Needs a click: the browser may show its permission question. */
  async function request() {
    const handle = await chosen();
    if (!handle) return null;
    return await handle.requestPermission(WRITABLE) === 'granted' ? handle : null;
  }

  async function exists(folder, name) {
    try {
      await folder.getFileHandle(name);
      return true;
    } catch (error) {
      // A folder with that name is in the way just as much as a file.
      return error.name !== 'NotFoundError';
    }
  }

  async function freeName(folder, name) {
    const dot = name.lastIndexOf('.');
    const [base, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
    let candidate = name;
    for (let n = 1; await exists(folder, candidate); n++) candidate = base + ' (' + n + ')' + extension;
    return candidate;
  }

  // Picking a free name and creating the file must not interleave.
  let creating = Promise.resolve();
  function createFile(root, path) {
    const result = creating.then(async () => {
      const parts = path.split('/').filter(Boolean);
      let folder = root;
      for (const part of parts.slice(0, -1)) folder = await folder.getDirectoryHandle(part, { create: true });
      const name = await freeName(folder, parts[parts.length - 1]);
      return { folder, name, file: await folder.getFileHandle(name, { create: true }) };
    });
    creating = result.catch(() => undefined);
    return result;
  }

  /**
   * @param {FileSystemDirectoryHandle} root
   * @param {string} path — like "shots/photo.jpg"; an existing file is kept
   * @param {Blob|ReadableStream} content
   * @returns {Promise<string>} the name that was used
   */
  async function write(root, path, content) {
    const { folder, name, file } = await createFile(root, path);
    try {
      const writable = await file.createWritable();
      if (content instanceof ReadableStream) await content.pipeTo(writable);
      else { await writable.write(content); await writable.close(); }
      return name;
    } catch (error) {
      await folder.removeEntry(name).catch(() => undefined);
      throw error;
    }
  }

  globalThis.SaveFolder = {
    isSupported: typeof showDirectoryPicker === 'function', remember, forget, chosen, open, request, write
  };
})();
