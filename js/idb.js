/**
 * idb.js
 * Minimal promise wrapper around IndexedDB for the inspector offline store.
 * Dependency-free on purpose (no `idb` package).
 *
 * Single database, single object store:
 *   'inspections' — keyPath 'id'. Captured photos live directly on the
 *   record as `record.files = [{ file: File, fileName, fileType, uploaded }]`
 *   (File objects are structured-cloneable), so there is no second store.
 */

const DB_NAME = 'narra-inspector';
const DB_VERSION = 1;
const INSPECTIONS_STORE = 'inspections';

function openInspectorDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is not available in this browser.'));
      return;
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(INSPECTIONS_STORE)) {
        db.createObjectStore(INSPECTIONS_STORE, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Could not open the offline database.'));
  });
}

async function withStore(storeName, mode, run) {
  const db = await openInspectorDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const result = run(tx.objectStore(storeName));
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error || new Error('Offline database error.'));
      tx.onabort = () => reject(tx.error || new Error('Offline database aborted.'));
    });
  } finally {
    db.close();
  }
}

function idbPut(storeName, value, key) {
  return withStore(storeName, 'readwrite', store => store.put(value, key));
}

function idbGet(storeName, key) {
  return withStore(storeName, 'readonly', store => {
    const request = store.get(key);
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  });
}

function idbGetAll(storeName) {
  return withStore(storeName, 'readonly', store => {
    const request = store.getAll();
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error);
    });
  });
}

function idbDelete(storeName, key) {
  return withStore(storeName, 'readwrite', store => store.delete(key));
}

export { openInspectorDb, idbPut, idbGet, idbGetAll, idbDelete, INSPECTIONS_STORE };
