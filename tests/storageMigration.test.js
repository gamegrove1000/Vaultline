import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LEGACY_STORAGE_PREFIX,
  LEGACY_IDB_DB_NAME,
  LEGACY_IDB_KEYSTORE_NAME,
} from '../src/legacyCrypto.js';
import {
  STORAGE_MIGRATED_FLAG,
  NEW_IDB_DB_NAME,
  NEW_IDB_KEYSTORE_NAME,
  migrateSyncStorage,
  migrateAsyncStorage,
  migrateLegacyStorage,
} from '../src/storageMigration.js';

function makeWebStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    get length() { return map.size; },
    key(i) { return [...map.keys()][i] ?? null; },
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); },
    dump() { return Object.fromEntries(map.entries()); },
  };
}

function makeFakeIndexedDb({ initialDbs = {}, hasDatabasesMethod = true } = {}) {
  // dbName -> { version, stores: Map<storeName, { keyPath, records: Map<key, val> }> }
  const dbs = new Map();
  for (const [name, spec] of Object.entries(initialDbs)) {
    const stores = new Map();
    for (const [sName, sSpec] of Object.entries(spec.stores || {})) {
      stores.set(sName, {
        keyPath: sSpec.keyPath ?? null,
        records: new Map(Object.entries(sSpec.records || {})),
      });
    }
    dbs.set(name, { version: spec.version || 1, stores });
  }
  const deletedDbs = [];
  const createdEmptyDbs = [];

  function wrapDb(name) {
    const dbRec = dbs.get(name);
    const storeNamesList = [...dbRec.stores.keys()];
    return {
      name,
      version: dbRec.version,
      objectStoreNames: {
        contains: (s) => dbRec.stores.has(s),
        [Symbol.iterator]: () => storeNamesList[Symbol.iterator](),
      },
      createObjectStore: (sName, opts = {}) => {
        const s = { keyPath: opts.keyPath ?? null, records: new Map() };
        dbRec.stores.set(sName, s);
        if (!storeNamesList.includes(sName)) storeNamesList.push(sName);
        return s;
      },
      close: () => {},
      transaction: (sName) => {
        const storeRec = dbRec.stores.get(sName);
        const tx = {
          oncomplete: null,
          onerror: null,
          abort: () => {},
          objectStore: () => ({
            getAllKeys: () => {
              const req = { onsuccess: null, result: [...storeRec.records.keys()] };
              queueMicrotask(() => req.onsuccess?.({ target: req }));
              return req;
            },
            getAll: () => {
              const req = { onsuccess: null, result: [...storeRec.records.values()] };
              queueMicrotask(() => req.onsuccess?.({ target: req }));
              return req;
            },
            get: (k) => {
              const req = { onsuccess: null, result: storeRec.records.get(k) };
              queueMicrotask(() => req.onsuccess?.({ target: req }));
              return req;
            },
            put: (val, explicitKey) => {
              const k = storeRec.keyPath ? val[storeRec.keyPath] : explicitKey;
              storeRec.records.set(k, val);
              return {};
            },
          }),
        };
        queueMicrotask(() => {
          setTimeout(() => tx.oncomplete?.(), 0);
        });
        return tx;
      },
    };
  }

  const api = {
    open(name, version) {
      const req = { onupgradeneeded: null, onsuccess: null, onerror: null, result: null, error: null };
      queueMicrotask(() => {
        const existed = dbs.has(name);
        const oldVersion = existed ? dbs.get(name).version : 0;
        const targetVersion = version ?? (existed ? oldVersion : 1);
        let aborted = false;

        if (!existed) {
          dbs.set(name, { version: targetVersion, stores: new Map() });
        }
        const wrapped = wrapDb(name);
        req.result = wrapped;

        if (!existed || (version && version > oldVersion)) {
          const fakeTx = {
            abort: () => {
              aborted = true;
              if (!existed) dbs.delete(name);
            },
          };
          req.onupgradeneeded?.({
            oldVersion,
            newVersion: targetVersion,
            target: { result: wrapped, transaction: fakeTx },
          });
        }

        if (aborted) {
          req.error = { name: 'AbortError' };
          req.onerror?.({ target: req });
          return;
        }
        if (!existed) createdEmptyDbs.push(name);
        if (dbs.has(name)) dbs.get(name).version = targetVersion;
        req.onsuccess?.({ target: req });
      });
      return req;
    },
    deleteDatabase(name) {
      const req = { onsuccess: null, onerror: null, onblocked: null };
      queueMicrotask(() => {
        dbs.delete(name);
        deletedDbs.push(name);
        req.onsuccess?.({ target: req });
      });
      return req;
    },
    _dbs: dbs,
    _deletedDbs: deletedDbs,
    _createdEmptyDbs: createdEmptyDbs,
  };

  if (hasDatabasesMethod) {
    api.databases = async () => [...dbs.entries()].map(([name, d]) => ({ name, version: d.version }));
  }

  return api;
}

function makeFakeCaches(initial = {}) {
  const stores = new Map();
  for (const [name, entries] of Object.entries(initial)) {
    stores.set(name, new Map(Object.entries(entries)));
  }
  return {
    async keys() { return [...stores.keys()]; },
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const m = stores.get(name);
      return {
        async keys() { return [...m.keys()]; },
        async match(req) { return m.get(req); },
        async put(req, resp) { m.set(req, resp); },
      };
    },
    async delete(name) { return stores.delete(name); },
    _stores: stores,
  };
}

test('migrateSyncStorage copies legacy keys, preserves newer subern keys, deletes old keys, and is idempotent', () => {
  const ls = makeWebStorage({
    [`${LEGACY_STORAGE_PREFIX}accounts_v1`]: '{"a":1}',
    [`${LEGACY_STORAGE_PREFIX}theme_v1`]: 'light',
    subern_theme_v1: 'dark', // newer key must NOT be overwritten
    unrelated_key: 'keep',
  });
  const ss = makeWebStorage({
    [`${LEGACY_STORAGE_PREFIX}session_unlock_v1`]: 'pw-secret',
    [`${LEGACY_STORAGE_PREFIX}guest_skip_v1`]: '1',
  });

  const first = migrateSyncStorage({ localStorage: ls, sessionStorage: ss });
  assert.equal(first.skipped, false);
  assert.equal(first.migratedKeys, 3); // accounts_v1, session_unlock_v1, guest_skip_v1
  assert.equal(first.removedKeys, 4);

  const lsDump = ls.dump();
  assert.equal(lsDump.subern_accounts_v1, '{"a":1}');
  assert.equal(lsDump.subern_theme_v1, 'dark');
  assert.equal(lsDump[`${LEGACY_STORAGE_PREFIX}accounts_v1`], undefined);
  assert.equal(lsDump[`${LEGACY_STORAGE_PREFIX}theme_v1`], undefined);
  assert.equal(lsDump.unrelated_key, 'keep');
  assert.equal(lsDump[STORAGE_MIGRATED_FLAG], '1');

  const ssDump = ss.dump();
  assert.equal(ssDump.subern_session_unlock_v1, 'pw-secret');
  assert.equal(ssDump.subern_guest_skip_v1, '1');
  assert.equal(ssDump[`${LEGACY_STORAGE_PREFIX}session_unlock_v1`], undefined);

  // Second run must be a fast-path no-op
  const second = migrateSyncStorage({ localStorage: ls, sessionStorage: ss });
  assert.equal(second.skipped, true);
  assert.equal(second.migratedKeys, 0);
});

test('migrateAsyncStorage aborts missing legacy DB probe without creating empty DBs', async () => {
  const idbNoList = makeFakeIndexedDb({ initialDbs: {}, hasDatabasesMethod: false });
  const caches = makeFakeCaches({});

  const res = await migrateAsyncStorage({ indexedDB: idbNoList, caches });
  assert.equal(res.queueDbMigrated, false);
  assert.equal(res.keystoreDbMigrated, false);
  assert.equal(idbNoList._dbs.size, 0, 'Missing legacy DBs must never be created empty');
  assert.equal(idbNoList._createdEmptyDbs.length, 0);
});

test('migrateAsyncStorage migrates IndexedDB (v2/v3 queue & keystore CryptoKey) and CacheStorage without overwriting', async () => {
  const fakeCryptoKey = { type: 'secret', extractable: false };
  const idb = makeFakeIndexedDb({
    initialDbs: {
      [LEGACY_IDB_DB_NAME]: {
        version: 2, // older v2 schema without thumb_cache
        stores: {
          queue: { keyPath: 'id', records: { q1: { id: 'q1', status: 'pending' } } },
          vault: {
            keyPath: 'id',
            records: {
              v1: { id: 'v1', filename: 'old.jpg' },
              v2: { id: 'v2', filename: 'old-version.jpg' },
            },
          },
          state: { keyPath: 'key', records: { albums_favs: { key: 'albums_favs', blob: 'enc' } } },
        },
      },
      [NEW_IDB_DB_NAME]: {
        version: 3,
        stores: {
          queue: { keyPath: 'id', records: {} },
          hashes: { keyPath: 'sha256', records: {} },
          vault: {
            keyPath: 'id',
            records: { v2: { id: 'v2', filename: 'newer-subern.jpg' } },
          },
          state: { keyPath: 'key', records: {} },
          thumb_cache: { keyPath: 'id', records: {} },
        },
      },
      [LEGACY_IDB_KEYSTORE_NAME]: {
        version: 1,
        stores: {
          keys: {
            keyPath: null,
            records: {
              wrap_key: fakeCryptoKey,
              device_private_key: { iv: [1, 2], data: [3, 4] },
            },
          },
        },
      },
    },
  });

  const caches = makeFakeCaches({
    [`${LEGACY_STORAGE_PREFIX}assets_v1`]: { '/a.png': 'old-a', '/b.png': 'old-b' },
    subern_assets_v1: { '/b.png': 'newer-b' },
  });

  const res = await migrateLegacyStorage({
    localStorage: makeWebStorage(),
    sessionStorage: makeWebStorage(),
    indexedDB: idb,
    caches,
  });

  assert.equal(res.async.queueDbMigrated, true);
  assert.equal(res.async.keystoreDbMigrated, true);
  assert.equal(res.async.cachesMigrated, 1);

  // Old DBs deleted, new DBs contain migrated + preserved records
  assert.equal(idb._dbs.has(LEGACY_IDB_DB_NAME), false);
  assert.equal(idb._dbs.has(LEGACY_IDB_KEYSTORE_NAME), false);
  assert.deepEqual(idb._deletedDbs, [LEGACY_IDB_DB_NAME, LEGACY_IDB_KEYSTORE_NAME]);

  const targetQueueDb = idb._dbs.get(NEW_IDB_DB_NAME);
  assert.equal(targetQueueDb.stores.get('queue').records.get('q1').status, 'pending');
  assert.equal(targetQueueDb.stores.get('vault').records.get('v1').filename, 'old.jpg');
  assert.equal(targetQueueDb.stores.get('vault').records.get('v2').filename, 'newer-subern.jpg');

  const targetKeystore = idb._dbs.get(NEW_IDB_KEYSTORE_NAME);
  assert.equal(targetKeystore.stores.get('keys').records.get('wrap_key'), fakeCryptoKey);
  assert.deepEqual(targetKeystore.stores.get('keys').records.get('device_private_key'), { iv: [1, 2], data: [3, 4] });

  // CacheStorage migrated without overwriting newer /b.png and old cache deleted
  assert.equal(caches._stores.has(`${LEGACY_STORAGE_PREFIX}assets_v1`), false);
  assert.equal(caches._stores.get('subern_assets_v1').get('/a.png'), 'old-a');
  assert.equal(caches._stores.get('subern_assets_v1').get('/b.png'), 'newer-b');
});
