// Minimal in-memory indexedDB with one store, enough for downloadQueue.js.
module.exports = function fakeIndexedDb(records = new Map()) {
  const later = fn => setImmediate(fn);
  const store = {
    put: (value, key) => { records.set(key, value); return {}; },
    get: key => ({ result: records.get(key) }),
    delete: key => { records.delete(key); return {}; },
    clear: () => { records.clear(); return {}; },
    count: () => ({ result: records.size })
  };
  const db = {
    close() {}, createObjectStore() {},
    transaction() { const t = { objectStore: () => store }; later(() => t.oncomplete()); return t; }
  };
  return { records, open() { const request = { result: db }; later(() => request.onsuccess()); return request; } };
};
