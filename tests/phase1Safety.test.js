import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isPhotoSafe,
  getFreeUpSpaceCandidates,
  executeFreeUpSpace,
  testRestoreRandomFive,
  FREE_SPACE_BATCH_SIZE,
} from '../src/restoreAndFreeSpace.js';
import { ITEM_STATUSES } from '../src/itemStatus.js';

test('Phase 1: corrupted, half-uploaded, and deleted Host files are never marked safe', () => {
  const corrupted = {
    id: 'c1',
    sha256: 'abc',
    hasLocalPhoneCopy: true,
    storageStatus: ITEM_STATUSES.VAULT_AND_HOST,
    hostIds: ['h1'],
    inVault: true,
    corrupted: true,
  };
  const halfUploaded = {
    id: 'h1',
    sha256: 'def',
    hasLocalPhoneCopy: true,
    storageStatus: ITEM_STATUSES.UPLOADING,
    hostIds: [],
    inVault: false,
    halfUploaded: true,
  };
  const hostDeleted = {
    id: 'd1',
    sha256: 'ghi',
    hasLocalPhoneCopy: true,
    storageStatus: ITEM_STATUSES.VAULT_AND_HOST,
    hostIds: ['h1'],
    inVault: true,
    hostDeleted: true,
  };
  const oneCopyOnly = {
    id: 'o1',
    sha256: 'jkl',
    hasLocalPhoneCopy: true,
    storageStatus: ITEM_STATUSES.VAULT_ONLY,
    hostIds: [],
    inVault: true,
  };

  assert.equal(isPhotoSafe(corrupted), false);
  assert.equal(isPhotoSafe(halfUploaded), false);
  assert.equal(isPhotoSafe(hostDeleted), false);
  assert.equal(isPhotoSafe(oneCopyOnly), false);
  assert.equal(
    getFreeUpSpaceCandidates([corrupted, halfUploaded, hostDeleted, oneCopyOnly]).length,
    0
  );
});

test('Phase 1: Host going offline mid-sync aborts remaining batches and deletes nothing offline', async () => {
  assert.equal(FREE_SPACE_BATCH_SIZE, 50);

  const candidates = Array.from({ length: 120 }, (_, i) => ({
    id: `p-${i}`,
    filename: `p-${i}.jpg`,
    sha256: `hash-${i}`,
  }));

  let online = true;
  let batchCount = 0;
  const trashed = [];

  const res = await executeFreeUpSpace({
    candidates,
    isOnlineFn: () => online,
    verifyLiveHashFn: async () => true,
    requestAndroidConfirmFn: async () => {
      batchCount++;
      if (batchCount === 2) {
        // Simulate Host/network going offline after batch 1
        online = false;
      }
      return true;
    },
    moveToTrashFn: async (p) => {
      trashed.push(p.id);
    },
  });

  // Batch 1 (50) & Batch 2 (50) ran before offline check stopped Batch 3 (20)
  assert.equal(res.abortedOffline, true);
  assert.equal(trashed.length, 100);
});

test('Phase 1: deleted Host file fails live hash check and is never moved to Trash', async () => {
  const candidates = [
    { id: 'host-missing', filename: 'gone.jpg', sha256: 'h1' },
    { id: 'missing-hash', filename: 'nohash.jpg', sha256: '' },
  ];
  const trashed = [];

  const res = await executeFreeUpSpace({
    candidates,
    isOnlineFn: () => true,
    verifyLiveHashFn: async (p) => p.id !== 'host-missing',
    requestAndroidConfirmFn: async () => true,
    moveToTrashFn: async (p) => trashed.push(p.id),
  });

  assert.equal(trashed.length, 0);
  assert.equal(res.deletedIds.length, 0);
  assert.equal(res.skipped.length, 2);
});

test('Phase 1: testRestoreRandomFive compares 5 random photos byte-for-byte', async () => {
  const originals = new Map();
  const photos = Array.from({ length: 8 }, (_, i) => {
    const bytes = new Uint8Array([i + 1, i + 2, i + 3, i + 4]);
    originals.set(`p-${i}`, bytes);
    return { id: `p-${i}`, filename: `p-${i}.jpg` };
  });

  const okRes = await testRestoreRandomFive({
    photos,
    decryptOriginalFn: async (p) => new Blob([originals.get(p.id)]),
    getOriginalBytesFn: async (p) => originals.get(p.id),
  });

  assert.equal(okRes.testedCount, 5);
  assert.equal(okRes.passedCount, 5);
  assert.equal(okRes.allPassed, true);

  // Corrupt one restored photo -> detected byte-for-byte
  const badRes = await testRestoreRandomFive({
    photos: photos.slice(0, 2),
    decryptOriginalFn: async (p) =>
      p.id === 'p-0' ? new Blob([new Uint8Array([99, 99, 99, 99])]) : new Blob([originals.get(p.id)]),
    getOriginalBytesFn: async (p) => originals.get(p.id),
  });
  assert.equal(badRes.allPassed, false);
  assert.deepEqual(badRes.failedIds, ['p-0']);
});
