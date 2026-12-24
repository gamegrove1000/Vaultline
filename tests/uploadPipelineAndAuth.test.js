import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { clearJwtCache, clearUserRateLimitCache } from '../worker/r2-worker.js';
import { unlockAccountKey, decryptImageBlob, wipeSessionKey } from '../src/crypto.js';
import { UploadManager, formatFinishLine } from '../src/uploadManager.js';
import { uploadLockedBlobToR2 } from '../src/r2Upload.js';
import { runUploadCheck } from '../src/uploadCheck.js';
import { perfTracker } from '../src/perfMonitor.js';

function createMemoryQueueStorage() {
  const queue = new Map();
  const hashes = new Set();
  const vault = new Map();
  return {
    async getAllQueueItems() {
      return [...queue.values()].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    },
    async saveQueueItem(it) {
      queue.set(it.id, { ...it });
    },
    async deleteQueueItem(id) {
      queue.delete(id);
    },
    async getAllHashes() {
      return [...hashes];
    },
    async saveHash(h) {
      hashes.add(h);
    },
    async saveVaultItem(v) {
      vault.set(v.id, v);
    },
    async getAllVaultItems() {
      return [...vault.values()];
    },
    _queue: queue,
    _hashes: hashes,
    _vault: vault,
  };
}

function createInMemoryWorkerEnv() {
  clearJwtCache();
  clearUserRateLimitCache();
  const objects = new Map();
  const multiparts = new Map();
  const abortedUploadIds = [];
  const putCounts = new Map();

  const bucket = {
    async get(key) {
      const val = objects.get(key);
      if (!val) return null;
      return {
        body: val,
        text: async () => new TextDecoder().decode(val),
        arrayBuffer: async () => val.buffer.slice(val.byteOffset, val.byteOffset + val.byteLength),
      };
    },
    async put(key, body) {
      const bytes = body instanceof Uint8Array ? body : new Uint8Array(body);
      objects.set(key, bytes);
      putCounts.set(key, (putCounts.get(key) || 0) + 1);
    },
    async delete(key) {
      objects.delete(key);
    },
    async createMultipartUpload(key) {
      const uploadId = `mp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      multiparts.set(uploadId, { key, parts: new Map() });
      return { key, uploadId };
    },
    resumeMultipartUpload(key, uploadId) {
      return {
        async uploadPart(partNumber, bodyStream) {
          const buf = await new Response(bodyStream).arrayBuffer();
          const entry = multiparts.get(uploadId);
          if (entry) entry.parts.set(partNumber, new Uint8Array(buf));
          return { partNumber, etag: `etag-${partNumber}` };
        },
        async complete(parts) {
          const entry = multiparts.get(uploadId);
          if (entry) {
            const ordered = parts.sort((a, b) => a.partNumber - b.partNumber).map((p) => entry.parts.get(p.partNumber));
            const total = ordered.reduce((s, b) => s + (b?.length || 0), 0);
            const joined = new Uint8Array(total);
            let off = 0;
            for (const b of ordered) {
              if (b) {
                joined.set(b, off);
                off += b.length;
              }
            }
            objects.set(key, joined);
            putCounts.set(key, (putCounts.get(key) || 0) + 1);
          }
          return { ok: true };
        },
        async abort() {
          abortedUploadIds.push(uploadId);
          multiparts.delete(uploadId);
          return { aborted: true };
        },
      };
    },
  };

  const env = {
    VAULT_BUCKET: bucket,
    ALLOWED_ORIGINS: 'https://localhost,https://subern.app',
    USER_RATE_LIMIT_MAX: '1000',
    USER_RATE_LIMIT_WINDOW_MS: '60000',
    verifyUserFn: async (jwt) => {
      if (jwt === 'hdr.userA.sig') return { id: 'user-a', email: 'a@example.com' };
      if (jwt === 'hdr.userB.sig') return { id: 'user-b', email: 'b@example.com' };
      return null;
    },
  };

  const fetchFn = (url, init) => worker.fetch(new Request(url, init), env);
  return { env, objects, putCounts, abortedUploadIds, fetchFn };
}

function makeFakePhoto(index, sizeBytes = 128 * 1024) {
  const bytes = new Uint8Array(sizeBytes);
  bytes[0] = 0xff;
  bytes[1] = 0xd8;
  bytes[2] = index & 0xff;
  bytes[sizeBytes - 1] = (index * 7 + 13) & 0xff;
  return new File([bytes], `photo_${index}.jpg`, { type: 'image/jpeg', lastModified: 1700000000000 + index * 1000 });
}

test('Upload Proof 1: 9 small photos finish cleanly with single PUT, parallel preview, haptics, and finish line', async () => {
  const { accountKey } = await unlockAccountKey('proof-pw-1');
  const { objects, fetchFn } = createInMemoryWorkerEnv();
  const storage = createMemoryQueueStorage();

  let itemDoneTicks = 0;
  let allDoneCount = 0;
  let putRequests = 0;
  let multipartRequests = 0;
  const wrappedFetch = async (url, init) => {
    if (String(url).includes('/object') && init?.method === 'PUT') putRequests += 1;
    if (String(url).includes('/multipart/')) multipartRequests += 1;
    return fetchFn(url, init);
  };

  perfTracker.reset();
  const mgr = new UploadManager({
    workerUrl: 'https://subern-storage.local',
    getAccessToken: async () => 'hdr.userA.sig',
    getUserId: async () => 'user-a',
    getAccountKey: () => accountKey,
    queueStorage: storage,
    fetchFn: wrappedFetch,
    nativeThumbFn: async () => new Blob([new Uint8Array(32 * 1024).fill(5)], { type: 'image/jpeg' }),
    onItemDone: () => { itemDoneTicks += 1; },
    onAllDone: () => { allDoneCount += 1; },
  });

  const files = Array.from({ length: 9 }, (_, i) => ({
    file: makeFakePhoto(i + 1, 150 * 1024),
    nativeId: String(100 + i),
  }));
  await mgr.enqueueFiles(files);
  const snap = await mgr.start();

  assert.equal(snap.stats.done, 9);
  assert.equal(snap.stats.failed, 0);
  assert.equal(snap.finishLine, '9 photos are safe in the cloud');
  assert.equal(itemDoneTicks, 9);
  assert.equal(allDoneCount, 1);
  // 9 originals + 9 previews = 18 single PUTs, ZERO multipart calls!
  assert.equal(putRequests, 18);
  assert.equal(multipartRequests, 0);
  // All keys live strictly under u/user-a/...
  for (const key of objects.keys()) {
    assert.ok(key.startsWith('u/user-a/'), `Expected u/user-a/ prefix, got ${key}`);
  }
  // Verify stored locked blob decrypts cleanly back to original bytes
  const firstOriginalKey = [...objects.keys()].find((k) => !k.includes('.thumb.'));
  const decrypted = await decryptImageBlob(new Blob([objects.get(firstOriginalKey)]), accountKey);
  assert.equal(decrypted.size, 150 * 1024);

  wipeSessionKey(accountKey);
});

test('Upload Proof 2: One corrupt file fails alone with real reason while the remaining 8 finish', async () => {
  const { accountKey } = await unlockAccountKey('proof-pw-2');
  const { fetchFn } = createInMemoryWorkerEnv();
  const storage = createMemoryQueueStorage();

  const mgr = new UploadManager({
    workerUrl: 'https://subern-storage.local',
    getAccessToken: async () => 'hdr.userA.sig',
    getUserId: async () => 'user-a',
    getAccountKey: () => accountKey,
    queueStorage: storage,
    fetchFn,
    backoffMs: [10, 20, 30],
  });

  const files = Array.from({ length: 9 }, (_, i) => makeFakePhoto(i + 1, 64 * 1024));
  // Make photo #3 corrupt (slice throws unreadable error)
  files[2] = {
    name: 'corrupt_3.jpg',
    size: 64 * 1024,
    type: 'image/jpeg',
    slice() {
      throw new Error('Corrupt media stream');
    },
  };

  await mgr.enqueueFiles(files);
  const snap = await mgr.start();

  assert.equal(snap.stats.done, 8);
  assert.equal(snap.stats.failed, 1);
  const failedItem = snap.items.find((it) => it.status === 'failed');
  assert.equal(failedItem.filename, 'corrupt_3.jpg');
  assert.match(failedItem.error, /Corrupt media stream/i);

  wipeSessionKey(accountKey);
});

test('Upload Proof 3: Wi-Fi cut and restore resumes cleanly without duplicates', async () => {
  const { accountKey } = await unlockAccountKey('proof-pw-3');
  const { objects, putCounts, fetchFn } = createInMemoryWorkerEnv();
  const storage = createMemoryQueueStorage();

  let online = true;
  let uploadedSoFar = 0;
  const mgr = new UploadManager({
    workerUrl: 'https://subern-storage.local',
    getAccessToken: async () => 'hdr.userA.sig',
    getUserId: async () => 'user-a',
    getAccountKey: () => accountKey,
    queueStorage: storage,
    fetchFn,
    deviceStateFn: () => ({ online, onWifi: true, batteryPct: 80, charging: false }),
    onItemDone: () => {
      uploadedSoFar += 1;
      if (uploadedSoFar === 2) online = false; // Cut Wi-Fi mid-batch!
    },
  });

  const files = Array.from({ length: 10 }, (_, i) => makeFakePhoto(i + 1, 64 * 1024));
  await mgr.enqueueFiles(files);
  const midSnap = await mgr.start();
  assert.equal(midSnap.paused, true);
  assert.equal(midSnap.pausedReason, 'offline');
  assert.ok(midSnap.stats.done >= 2 && midSnap.stats.done < 10);

  // Restore Wi-Fi and resume
  online = true;
  const finalSnap = await mgr.resume();
  assert.equal(finalSnap.stats.done, 10);
  assert.equal(finalSnap.stats.failed, 0);
  assert.equal(objects.size, 10);
  for (const [k, count] of putCounts.entries()) {
    assert.equal(count, 1, `Idempotent key ${k} must be uploaded once without duplicates`);
  }

  wipeSessionKey(accountKey);
});

test('Upload Proof 4: App restart resumes unfinished persisted items without duplicates', async () => {
  const { accountKey } = await unlockAccountKey('proof-pw-4');
  const { objects, putCounts, fetchFn } = createInMemoryWorkerEnv();
  const storage = createMemoryQueueStorage();

  const files = Array.from({ length: 5 }, (_, i) => makeFakePhoto(i + 1, 64 * 1024));
  // First session completes 2 items and gets interrupted
  const mgr1 = new UploadManager({
    workerUrl: 'https://subern-storage.local',
    getAccessToken: async () => 'hdr.userA.sig',
    getUserId: async () => 'user-a',
    getAccountKey: () => accountKey,
    queueStorage: storage,
    fetchFn,
    deviceStateFn: () => ({ online: true, onWifi: false, batteryPct: 14, charging: false }), // battery < 15% pauses immediately
  });
  await mgr1.enqueueFiles(files);
  const pausedSnap = await mgr1.start();
  assert.equal(pausedSnap.pausedReason, 'battery_low');
  assert.equal(pausedSnap.stats.done, 0);

  // Simulate app restart with a brand new UploadManager instance reading persisted IndexedDB queue
  const mgr2 = new UploadManager({
    workerUrl: 'https://subern-storage.local',
    getAccessToken: async () => 'hdr.userA.sig',
    getUserId: async () => 'user-a',
    getAccountKey: () => accountKey,
    queueStorage: storage,
    fetchFn,
    deviceStateFn: () => ({ online: true, onWifi: true, batteryPct: 85, charging: true }),
  });
  const restored = await mgr2.initFromStorage();
  assert.equal(restored.length, 5);
  const resumedSnap = await mgr2.start();
  assert.equal(resumedSnap.stats.done, 5);
  assert.equal(objects.size, 5);
  for (const count of putCounts.values()) {
    assert.equal(count, 1);
  }

  wipeSessionKey(accountKey);
});

test('Upload Proof 5: Slow network triggers timeout, backoff retry, and slow-connection notice without silent stall', async () => {
  const { accountKey } = await unlockAccountKey('proof-pw-5');
  const { fetchFn } = createInMemoryWorkerEnv();
  const storage = createMemoryQueueStorage();

  let attempts = 0;
  let sawSlowNotice = false;
  const flakySlowFetch = async (url, init) => {
    attempts += 1;
    if (attempts <= 2) {
      // Simulate hung socket until AbortController fires
      return new Promise((_, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const e = new Error('Aborted');
          e.name = 'AbortError';
          reject(e);
        });
      });
    }
    return fetchFn(url, init);
  };

  const mgr = new UploadManager({
    workerUrl: 'https://subern-storage.local',
    getAccessToken: async () => 'hdr.userA.sig',
    getUserId: async () => 'user-a',
    getAccountKey: () => accountKey,
    queueStorage: storage,
    fetchFn: flakySlowFetch,
    smallTimeoutMs: 120,
    stepWatchdogMs: 500,
    stallNoticeMs: 60,
    backoffMs: [20, 30, 40],
    onStateChange: (s) => {
      if (s.stalled && /Still working, slow connection/i.test(s.stallMessage)) {
        sawSlowNotice = true;
      }
    },
  });

  await mgr.enqueueFiles([makeFakePhoto(1, 32 * 1024)]);
  const snap = await mgr.start();
  assert.equal(snap.stats.done, 1);
  assert.equal(attempts, 3); // 2 timed-out attempts + 1 succeeding retry
  assert.equal(sawSlowNotice, true);
  assert.equal(formatFinishLine(1, 0), '1 photo is safe in the cloud');

  wipeSessionKey(accountKey);
});

test('Upload Proof 6: Large file (>20 MB) uses 8 MB multipart with 3 concurrent parts and aborts on cancel', async () => {
  const { fetchFn, abortedUploadIds } = createInMemoryWorkerEnv();
  const bigBlob = new Blob([new Uint8Array(25 * 1024 * 1024)], { type: 'application/octet-stream' });

  let maxInFlightParts = 0;
  let currentInFlightParts = 0;
  const trackingFetch = async (url, init) => {
    const isPart = String(url).includes('/multipart/part');
    if (isPart) {
      currentInFlightParts += 1;
      if (currentInFlightParts > maxInFlightParts) maxInFlightParts = currentInFlightParts;
      await new Promise((r) => setTimeout(r, 25));
    }
    try {
      return await fetchFn(url, init);
    } finally {
      if (isPart) currentInFlightParts -= 1;
    }
  };

  const res = await uploadLockedBlobToR2({
    blob: bigBlob,
    workerUrl: 'https://subern-storage.local',
    accessToken: 'hdr.userA.sig',
    objectKey: 'u/user-a/big-video.vlt3',
    fetchFn: trackingFetch,
  });
  assert.equal(res.mode, 'multipart');
  assert.equal(res.partsCount, 4); // ceil(25 MB / 8 MB) = 4 parts
  assert.equal(maxInFlightParts, 3); // 3 parts uploaded concurrently

  // Verify cancel calls /multipart/abort
  const ac = new AbortController();
  let partsStarted = 0;
  const cancelFetch = async (url, init) => {
    if (String(url).includes('/multipart/part')) {
      partsStarted += 1;
      if (partsStarted === 1) ac.abort();
    }
    return fetchFn(url, init);
  };
  await assert.rejects(
    () =>
      uploadLockedBlobToR2({
        blob: bigBlob,
        workerUrl: 'https://subern-storage.local',
        accessToken: 'hdr.userA.sig',
        objectKey: 'u/user-a/cancelled.vlt3',
        signal: ac.signal,
        fetchFn: cancelFetch,
      }),
    { name: 'AbortError' }
  );
  assert.ok(abortedUploadIds.length >= 1, 'Multipart upload must call /multipart/abort on cancel');
});

test('Upload Proof 7: 256 KB Upload Check passes PUT -> GET -> verify -> DELETE & Worker enforces 401/403/400', async () => {
  const { fetchFn } = createInMemoryWorkerEnv();
  const { accountKey } = await unlockAccountKey('proof-pw-7');

  // 256 KB Upload Check end-to-end
  const check = await runUploadCheck({
    workerUrl: 'https://subern-storage.local',
    accessToken: 'hdr.userA.sig',
    userId: 'user-a',
    accountKey,
    fetchFn,
  });
  assert.equal(check.ok, true);
  assert.equal(check.status, 200);
  assert.ok(check.timings.lock >= 0);
  assert.ok(check.timings.request >= 0);

  // No token -> 401
  const r401 = await fetchFn('https://subern-storage.local/object?key=u/user-a/x.vlt3');
  assert.equal(r401.status, 401);

  // Another user's key -> 403
  const r403 = await fetchFn('https://subern-storage.local/object?key=u/user-b/x.vlt3', {
    headers: { Authorization: 'Bearer hdr.userA.sig' },
  });
  assert.equal(r403.status, 403);

  // Bad key -> 400
  const r400 = await fetchFn('https://subern-storage.local/object?key=../bad', {
    headers: { Authorization: 'Bearer hdr.userA.sig' },
  });
  assert.equal(r400.status, 400);

  wipeSessionKey(accountKey);
});
