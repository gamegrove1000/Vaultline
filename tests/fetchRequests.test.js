import test from 'node:test';
import assert from 'node:assert/strict';
import { isDeviceOnline, HEARTBEAT_TIMEOUT_MS } from '../src/deviceCrypto.js';
import { FetchRequestStore, TEMP_EXPIRY_MS, isFetchRequestExpired } from '../src/fetchRequests.js';

function createMemoryListStorage() {
  let list = [];
  return {
    async load() {
      return JSON.parse(JSON.stringify(list));
    },
    async save(next) {
      list = JSON.parse(JSON.stringify(next));
    },
  };
}

test('heartbeat determines online vs offline status', () => {
  const now = Date.now();
  const onlineHost = { id: 'h1', name: 'Home PC', revoked: false, lastSeen: new Date(now - 10_000).toISOString() };
  const offlineHost = { id: 'h2', name: 'Home PC', revoked: false, lastSeen: new Date(now - HEARTBEAT_TIMEOUT_MS - 5000).toISOString() };
  const revokedHost = { id: 'h3', name: 'Home PC', revoked: true, lastSeen: new Date(now).toISOString() };

  assert.equal(isDeviceOnline(onlineHost, now), true);
  assert.equal(isDeviceOnline(offlineHost, now), false);
  assert.equal(isDeviceOnline(revokedHost, now), false);
});

test('host-only fetch request queues when host is offline and fulfills with 24h expiry when online', async () => {
  const storage = createMemoryListStorage();
  const store = new FetchRequestStore(storage);
  const now = 1_700_000_000_000;

  const offlineHost = {
    id: 'host-1',
    name: 'Living Room PC',
    revoked: false,
    lastSeen: new Date(now - 120_000).toISOString(),
  };

  const res1 = await store.createFetchRequest({ itemId: 'photo-9', hostDevice: offlineHost, nowMs: now });
  assert.equal(res1.hostOnline, false);
  assert.equal(res1.message, 'Stored on Living Room PC, currently offline');
  assert.equal(res1.request.status, 'pending');

  // Host comes back online via heartbeat and checks pending requests
  const pending = await store.getPendingForHost('host-1');
  assert.equal(pending.length, 1);
  assert.equal(pending[0].itemId, 'photo-9');

  const readyReq = await store.markReady({
    requestId: pending[0].id,
    tempR2Key: 'temp/photo-9.vlt2',
    nowMs: now + 5000,
  });

  assert.equal(readyReq.status, 'ready');
  assert.equal(readyReq.tempR2Key, 'temp/photo-9.vlt2');
  assert.equal(readyReq.expiresAt, now + 5000 + TEMP_EXPIRY_MS);
  assert.equal(isFetchRequestExpired(readyReq, now + 10_000), false);
  assert.equal(isFetchRequestExpired(readyReq, readyReq.expiresAt + 1), true);
});
