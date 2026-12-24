import { migrateAsyncStorage } from './storageMigration.js';

const DB_NAME = 'subern_db_v1';
const DB_VERSION = 3;

async function openDb() {
  await migrateAsyncStorage();
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('queue')) {
        db.createObjectStore('queue', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('hashes')) {
        db.createObjectStore('hashes', { keyPath: 'sha256' });
      }
      if (!db.objectStoreNames.contains('vault')) {
        db.createObjectStore('vault', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('state')) {
        db.createObjectStore('state', { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains('thumb_cache')) {
        db.createObjectStore('thumb_cache', { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function runTx(storeName, mode, action) {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        const req = action(store);
        tx.oncomplete = () => resolve(req?.result);
        tx.onerror = () => reject(tx.error);
      })
  );
}

export const queueStorage = {
  async getAllQueueItems() {
    const items = await runTx('queue', 'readonly', (store) => store.getAll());
    return (items || []).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  },

  async saveQueueItem(item) {
    await runTx('queue', 'readwrite', (store) => store.put(item));
  },

  async deleteQueueItem(id) {
    await runTx('queue', 'readwrite', (store) => store.delete(id));
  },

  async getAllHashes() {
    const rows = await runTx('hashes', 'readonly', (store) => store.getAll());
    return (rows || []).map((r) => r.sha256);
  },

  async saveHash(sha256) {
    await runTx('hashes', 'readwrite', (store) => store.put({ sha256 }));
  },

  async saveVaultItem(vaultItem) {
    await runTx('vault', 'readwrite', (store) => store.put(vaultItem));
  },

  async getAllVaultItems() {
    const items = await runTx('vault', 'readonly', (store) => store.getAll());
    return (items || []).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  },

  async saveEncryptedState(blob) {
    await runTx('state', 'readwrite', (store) => store.put({ key: 'albums_favs', blob }));
  },

  async loadEncryptedState() {
    const row = await runTx('state', 'readonly', (store) => store.get('albums_favs'));
    return row?.blob || null;
  },

  async saveWrappedCacheKey(wrapped) {
    await runTx('state', 'readwrite', (store) => store.put({ key: 'wrapped_cache_key', wrapped }));
  },

  async loadWrappedCacheKey() {
    const row = await runTx('state', 'readonly', (store) => store.get('wrapped_cache_key'));
    return row?.wrapped || null;
  },

  async getThumbCacheItem(id) {
    return (await runTx('thumb_cache', 'readonly', (store) => store.get(id))) || null;
  },

  async getAllThumbCache() {
    return (await runTx('thumb_cache', 'readonly', (store) => store.getAll())) || [];
  },

  async saveThumbCacheItem(entry) {
    await runTx('thumb_cache', 'readwrite', (store) => store.put(entry));
  },

  async deleteThumbCacheItem(id) {
    await runTx('thumb_cache', 'readwrite', (store) => store.delete(id));
  },

  async clearThumbCache() {
    await runTx('thumb_cache', 'readwrite', (store) => store.clear());
  },
};
