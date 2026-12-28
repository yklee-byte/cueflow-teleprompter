const DB_NAME = 'cueflow-db';
const DB_VERSION = 1;

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains('scripts')) {
        const s = db.createObjectStore('scripts', { keyPath: 'id' });
        s.createIndex('updatedAt', 'updatedAt', { unique: false });
      }
      if (!db.objectStoreNames.contains('takes')) {
        const t = db.createObjectStore('takes', { keyPath: 'id' });
        t.createIndex('scriptId', 'scriptId', { unique: false });
        t.createIndex('createdAt', 'createdAt', { unique: false });
      }
      if (!db.objectStoreNames.contains('prefs')) {
        db.createObjectStore('prefs', { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txPromise(storeName, mode, fn) {
  return openDB().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    const result = fn(store);
    tx.oncomplete = () => resolve(result?._result ?? result?.result ?? result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  }));
}

export async function getAllScripts() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('scripts', 'readonly');
    const req = tx.objectStore('scripts').getAll();
    req.onsuccess = () => {
      const list = req.result || [];
      list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      resolve(list);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function getScript(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('scripts', 'readonly');
    const req = tx.objectStore('scripts').get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

export async function saveScript(script) {
  return txPromise('scripts', 'readwrite', (store) => store.put(script));
}

export async function deleteScript(id) {
  return txPromise('scripts', 'readwrite', (store) => store.delete(id));
}

export async function getAllTakes() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('takes', 'readonly');
    const req = tx.objectStore('takes').getAll();
    req.onsuccess = () => {
      const list = req.result || [];
      list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      resolve(list);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function saveTake(take) {
  return txPromise('takes', 'readwrite', (store) => store.put(take));
}

export async function deleteTake(id) {
  return txPromise('takes', 'readwrite', (store) => store.delete(id));
}

export async function clearAllTakes() {
  return txPromise('takes', 'readwrite', (store) => store.clear());
}

export async function getPref(key, fallback = null) {
  const db = await openDB();
  return new Promise((resolve) => {
    const tx = db.transaction('prefs', 'readonly');
    const req = tx.objectStore('prefs').get(key);
    req.onsuccess = () => resolve(req.result ? req.result.value : fallback);
    req.onerror = () => resolve(fallback);
  });
}

export async function setPref(key, value) {
  return txPromise('prefs', 'readwrite', (store) => store.put({ key, value }));
}

export async function estimateStorageUsage() {
  if (navigator.storage && navigator.storage.estimate) {
    try {
      const est = await navigator.storage.estimate();
      return { usage: est.usage || 0, quota: est.quota || 0 };
    } catch {
      return { usage: 0, quota: 0 };
    }
  }
  return { usage: 0, quota: 0 };
}
