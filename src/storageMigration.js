import {
  LEGACY_STORAGE_PREFIX,
  LEGACY_IDB_DB_NAME,
  LEGACY_IDB_KEYSTORE_NAME,
} from './legacyCrypto.js';

export const STORAGE_MIGRATED_FLAG = 'subern_storage_migrated_v1';
export const NEW_STORAGE_PREFIX = 'subern_';
export const NEW_IDB_DB_NAME = 'subern_db_v1';
export const NEW_IDB_KEYSTORE_NAME = 'subern_keystore_v1';

const QUEUE_STORES = [
  { name: 'queue', keyPath: 'id' },
  { name: 'hashes', keyPath: 'sha256' },
  { name: 'vault', keyPath: 'id' },
  { name: 'state', keyPath: 'key' },
  { name: 'thumb_cache', keyPath: 'id' },
];

let sharedAsyncMigrationPromise = null;

function listLegacyKeys(store) {
  if (!store) return [];
  const keys = [];
  try {
    if (typeof store.length === 'number' && typeof store.key === 'function') {
      for (let i = 0; i < store.length; i += 1) {
        const k = store.key(i);
        if (typeof k === 'string' && k.startsWith(LEGACY_STORAGE_PREFIX)) {
          keys.push(k);
        }
      }
      return keys;
    }
    for (const k of Object.keys(store)) {
      if (k.startsWith(LEGACY_STORAGE_PREFIX)) keys.push(k);
    }
  } catch {
    // ignore storage access errors
  }
  return keys;
}

/**
 * Synchronously migrate all legacy localStorage & sessionStorage keys to `subern_`
 * without overwriting newer Subern data, then delete the old keys.
 */
export function migrateSyncStorage({ localStorage: lsArg, sessionStorage: ssArg } = {}) {
  let ls = null;
  let ss = null;
  try {
    ls = lsArg !== undefined ? lsArg : (typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null);
  } catch {
    ls = null;
  }
  try {
    ss = ssArg !== undefined ? ssArg : (typeof globalThis.sessionStorage !== 'undefined' ? globalThis.sessionStorage : null);
  } catch {
    ss = null;
  }

  if (!ls && !ss) {
    return { migratedKeys: 0, removedKeys: 0, skipped: true };
  }

  const legacyLsKeys = listLegacyKeys(ls);
  const legacySsKeys = listLegacyKeys(ss);

  let alreadyFlagged = false;
  try {
    alreadyFlagged = ls?.getItem?.(STORAGE_MIGRATED_FLAG) === '1';
  } catch {
    alreadyFlagged = false;
  }

  if (alreadyFlagged && legacyLsKeys.length === 0 && legacySsKeys.length === 0) {
    return { migratedKeys: 0, removedKeys: 0, skipped: true };
  }

  let migratedKeys = 0;
  let removedKeys = 0;

  for (const [store, keys] of [
    [ls, legacyLsKeys],
    [ss, legacySsKeys],
  ]) {
    if (!store) continue;
    for (const oldKey of keys) {
      try {
        const newKey = `${NEW_STORAGE_PREFIX}${oldKey.slice(LEGACY_STORAGE_PREFIX.length)}`;
        const oldVal = store.getItem(oldKey);
        const existingNew = store.getItem(newKey);
        if ((existingNew === null || existingNew === undefined) && oldVal !== null && oldVal !== undefined) {
          store.setItem(newKey, oldVal);
          migratedKeys += 1;
        }
        store.removeItem(oldKey);
        removedKeys += 1;
      } catch {
        // ignore per-key failure
      }
    }
  }

  try {
    ls?.setItem?.(STORAGE_MIGRATED_FLAG, '1');
  } catch {
    // ignore
  }

  return { migratedKeys, removedKeys, skipped: false };
}

async function checkLegacyDbExists(idb, dbName) {
  if (!idb) return false;
  if (typeof idb.databases === 'function') {
    try {
      const dbs = await idb.databases();
      if (Array.isArray(dbs)) {
        return dbs.some((d) => d?.name === dbName);
      }
    } catch {
      // fall through to safe open probe
    }
  }

  return new Promise((resolve) => {
    let abortedMissing = false;
    let req;
    try {
      req = idb.open(dbName);
    } catch {
      resolve(false);
      return;
    }
    req.onupgradeneeded = (ev) => {
      if (ev.oldVersion === 0) {
        abortedMissing = true;
        try {
          ev.target.transaction.abort();
        } catch {
          // ignore
        }
      }
    };
    req.onsuccess = (ev) => {
      try {
        ev.target.result?.close?.();
      } catch {
        // ignore
      }
      resolve(!abortedMissing);
    };
    req.onerror = () => resolve(false);
  });
}

function openExistingDb(idb, name) {
  return new Promise((resolve, reject) => {
    const req = idb.open(name);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function openTargetQueueDb(idb) {
  return new Promise((resolve, reject) => {
    const req = idb.open(NEW_IDB_DB_NAME, 3);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const spec of QUEUE_STORES) {
        if (!db.objectStoreNames.contains(spec.name)) {
          db.createObjectStore(spec.name, { keyPath: spec.keyPath });
        }
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function openTargetKeystoreDb(idb) {
  return new Promise((resolve, reject) => {
    const req = idb.open(NEW_IDB_KEYSTORE_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('keys')) {
        db.createObjectStore('keys');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function readStoreEntries(db, storeName) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    if (typeof store.getAllKeys === 'function' && typeof store.getAll === 'function') {
      const keysReq = store.getAllKeys();
      const valsReq = store.getAll();
      let keys = null;
      let vals = null;
      keysReq.onsuccess = () => { keys = keysReq.result || []; };
      valsReq.onsuccess = () => { vals = valsReq.result || []; };
      tx.oncomplete = () => {
        const out = [];
        const len = Math.min((keys || []).length, (vals || []).length);
        for (let i = 0; i < len; i += 1) {
          out.push({ key: keys[i], value: vals[i] });
        }
        resolve(out);
      };
      tx.onerror = () => reject(tx.error);
      return;
    }

    const out = [];
    const curReq = store.openCursor();
    curReq.onsuccess = (ev) => {
      const cursor = ev.target.result;
      if (cursor) {
        out.push({ key: cursor.key, value: cursor.value });
        cursor.continue();
      }
    };
    tx.oncomplete = () => resolve(out);
    tx.onerror = () => reject(tx.error);
  });
}

function copyMissingEntries(targetDb, storeName, entries, hasKeyPath) {
  if (!entries.length) return Promise.resolve(0);
  return new Promise((resolve, reject) => {
    const tx = targetDb.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    let copied = 0;
    for (const { key, value } of entries) {
      const getReq = store.get(key);
      getReq.onsuccess = () => {
        if (getReq.result === undefined) {
          if (hasKeyPath) store.put(value);
          else store.put(value, key);
          copied += 1;
        }
      };
    }
    tx.oncomplete = () => resolve(copied);
    tx.onerror = () => reject(tx.error);
  });
}

function verifyKeysPresent(targetDb, storeName, keys) {
  if (!keys.length) return Promise.resolve(true);
  return new Promise((resolve, reject) => {
    const tx = targetDb.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    let allOk = true;
    for (const key of keys) {
      const req = store.get(key);
      req.onsuccess = () => {
        if (req.result === undefined) allOk = false;
      };
    }
    tx.oncomplete = () => resolve(allOk);
    tx.onerror = () => reject(tx.error);
  });
}

function deleteDatabase(idb, name) {
  return new Promise((resolve) => {
    try {
      const req = idb.deleteDatabase(name);
      req.onsuccess = () => resolve(true);
      req.onerror = () => resolve(false);
      req.onblocked = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

async function runAsyncMigration({ indexedDB: idbArg, caches: cachesArg } = {}) {
  const idb = idbArg !== undefined ? idbArg : (typeof globalThis.indexedDB !== 'undefined' ? globalThis.indexedDB : null);
  const cacheApi = cachesArg !== undefined ? cachesArg : (typeof globalThis.caches !== 'undefined' ? globalThis.caches : null);

  const result = {
    queueDbMigrated: false,
    keystoreDbMigrated: false,
    cachesMigrated: 0,
  };

  if (idb) {
    // 1. Migrate queue / vault / thumb_cache DB
    try {
      if (await checkLegacyDbExists(idb, LEGACY_IDB_DB_NAME)) {
        const oldDb = await openExistingDb(idb, LEGACY_IDB_DB_NAME);
        const targetDb = await openTargetQueueDb(idb);
        let allVerified = true;

        try {
          for (const spec of QUEUE_STORES) {
            if (!oldDb.objectStoreNames.contains(spec.name)) continue;
            if (!targetDb.objectStoreNames.contains(spec.name)) continue;
            const entries = await readStoreEntries(oldDb, spec.name);
            await copyMissingEntries(targetDb, spec.name, entries, true);
            const verified = await verifyKeysPresent(
              targetDb,
              spec.name,
              entries.map((e) => e.key)
            );
            if (!verified) allVerified = false;
          }
        } finally {
          try { oldDb.close?.(); } catch {}
          try { targetDb.close?.(); } catch {}
        }

        if (allVerified) {
          await deleteDatabase(idb, LEGACY_IDB_DB_NAME);
          result.queueDbMigrated = true;
        }
      }
    } catch {
      // keep old DB intact if migration fails
    }

    // 2. Migrate device keystore DB (supports structured-cloned CryptoKey)
    try {
      if (await checkLegacyDbExists(idb, LEGACY_IDB_KEYSTORE_NAME)) {
        const oldDb = await openExistingDb(idb, LEGACY_IDB_KEYSTORE_NAME);
        const targetDb = await openTargetKeystoreDb(idb);
        let allVerified = true;

        try {
          if (oldDb.objectStoreNames.contains('keys') && targetDb.objectStoreNames.contains('keys')) {
            const entries = await readStoreEntries(oldDb, 'keys');
            await copyMissingEntries(targetDb, 'keys', entries, false);
            const verified = await verifyKeysPresent(
              targetDb,
              'keys',
              entries.map((e) => e.key)
            );
            if (!verified) allVerified = false;
          }
        } finally {
          try { oldDb.close?.(); } catch {}
          try { targetDb.close?.(); } catch {}
        }

        if (allVerified) {
          await deleteDatabase(idb, LEGACY_IDB_KEYSTORE_NAME);
          result.keystoreDbMigrated = true;
        }
      }
    } catch {
      // keep old keystore DB intact if migration fails
    }
  }

  // 3. Migrate CacheStorage caches
  if (cacheApi && typeof cacheApi.keys === 'function') {
    try {
      const names = await cacheApi.keys();
      for (const oldName of names) {
        if (typeof oldName !== 'string' || !oldName.startsWith(LEGACY_STORAGE_PREFIX)) continue;
        const newName = `${NEW_STORAGE_PREFIX}${oldName.slice(LEGACY_STORAGE_PREFIX.length)}`;
        const oldCache = await cacheApi.open(oldName);
        const newCache = await cacheApi.open(newName);
        const requests = await oldCache.keys();
        for (const req of requests) {
          const already = await newCache.match(req);
          if (!already) {
            const resp = await oldCache.match(req);
            if (resp) await newCache.put(req, resp);
          }
        }
        await cacheApi.delete(oldName);
        result.cachesMigrated += 1;
      }
    } catch {
      // ignore CacheStorage unavailability
    }
  }

  return result;
}

/**
 * Asynchronously migrate IndexedDB databases and CacheStorage entries from legacy
 * prefixes to `subern_*`. Uses a safe probe that never creates missing legacy DBs.
 */
export function migrateAsyncStorage(opts) {
  if (opts && (opts.indexedDB !== undefined || opts.caches !== undefined)) {
    return runAsyncMigration(opts);
  }
  if (!sharedAsyncMigrationPromise) {
    sharedAsyncMigrationPromise = runAsyncMigration().catch((err) => {
      sharedAsyncMigrationPromise = null;
      throw err;
    });
  }
  return sharedAsyncMigrationPromise;
}

export async function migrateLegacyStorage(opts = {}) {
  const sync = migrateSyncStorage(opts);
  const asyncRes = await migrateAsyncStorage(opts);
  return { sync, async: asyncRes };
}
