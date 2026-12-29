const DB_NAME = 'cueflow-db';
const DB_VERSION = 1;

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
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
    req.onblocked = () => {
      console.warn('CueFlow IndexedDB upgrade blocked by another open tab.');
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      db.onclose = () => {
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });

  return dbPromise;
}

function txPromise(storeName, mode, fn) {
  return openDB().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    let reqResult;
    const req = fn(store);
    if (req && typeof req === 'object' && 'onsuccess' in req) {
      req.onsuccess = () => { reqResult = req.result; };
      req.onerror = () => { /* tx.onerror handles rejection */ };
    } else {
      reqResult = req;
    }
    tx.oncomplete = () => resolve(reqResult);
    tx.onerror = () => reject(tx.error || req?.error);
    tx.onabort = () => reject(tx.error || req?.error || new Error('Transaction aborted'));
  }));
}

export async function getAllScripts() {
  const list = (await txPromise('scripts', 'readonly', (store) => store.getAll())) || [];
  list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  return list;
}

export async function getScript(id) {
  return (await txPromise('scripts', 'readonly', (store) => store.get(id))) || null;
}

export async function saveScript(script) {
  return txPromise('scripts', 'readwrite', (store) => store.put(script));
}

export async function deleteScript(id) {
  return txPromise('scripts', 'readwrite', (store) => store.delete(id));
}

export async function getAllTakes() {
  const list = (await txPromise('takes', 'readonly', (store) => store.getAll())) || [];
  list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  return list;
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
  try {
    const rec = await txPromise('prefs', 'readonly', (store) => store.get(key));
    return rec ? rec.value : fallback;
  } catch {
    return fallback;
  }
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

export async function requestPersistentStorage() {
  if (navigator.storage && typeof navigator.storage.persist === 'function') {
    try {
      return await navigator.storage.persist();
    } catch {
      return false;
    }
  }
  return false;
}
