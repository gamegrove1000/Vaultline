import test from 'node:test';
import assert from 'node:assert/strict';
import { getFreeUpSpaceCandidates, executeFreeUpSpace } from '../src/restoreAndFreeSpace.js';

test('Part 3 Safety 1: Only one copy exists is never offered or deleted', async () => {
  const photos = [
    { id: '1', filename: 'one.jpg', sha256: 'aaa', hasLocalPhoneCopy: true, storageStatus: 'vault only', localSizeBytes: 500 },
  ];
  assert.equal(getFreeUpSpaceCandidates(photos).length, 0);

  let deleted = 0;
  const res = await executeFreeUpSpace({
    candidates: [],
    verifyLiveHashFn: async () => true,
    requestAndroidConfirmFn: async () => true,
    moveToTrashFn: async () => { deleted += 1; },
  });
  assert.equal(deleted, 0);
  assert.equal(res.deletedIds.length, 0);
});

test('Part 3 Safety 2: Corrupt copy on Host fails live hash check and deletes nothing', async () => {
  let deleted = 0;
  const res = await executeFreeUpSpace({
    candidates: [{ id: '2', filename: 'corrupt.jpg', sha256: 'expected', hasLocalPhoneCopy: true, storageStatus: 'vault and host', localSizeBytes: 500 }],
    verifyLiveHashFn: async () => false,
    requestAndroidConfirmFn: async () => true,
    moveToTrashFn: async () => { deleted += 1; },
  });
  assert.equal(deleted, 0);
  assert.equal(res.skipped.length, 1);
});

test('Part 3 Safety 3: Offline laptop aborts immediately and deletes nothing', async () => {
  let deleted = 0;
  const res = await executeFreeUpSpace({
    candidates: [{ id: '3', filename: 'off.jpg', sha256: 'abc', hasLocalPhoneCopy: true, storageStatus: 'vault and host', localSizeBytes: 500 }],
    isOnlineFn: () => false,
    verifyLiveHashFn: async () => true,
    requestAndroidConfirmFn: async () => true,
    moveToTrashFn: async () => { deleted += 1; },
  });
  assert.equal(deleted, 0);
  assert.equal(res.abortedOffline, true);
});

test('Part 3 Safety 4: Cancelled Android confirmation deletes nothing', async () => {
  let deleted = 0;
  const res = await executeFreeUpSpace({
    candidates: [{ id: '4', filename: 'cancel.jpg', sha256: 'abc', hasLocalPhoneCopy: true, storageStatus: 'vault and host', localSizeBytes: 500 }],
    verifyLiveHashFn: async () => true,
    requestAndroidConfirmFn: async () => false,
    moveToTrashFn: async () => { deleted += 1; },
  });
  assert.equal(deleted, 0);
  assert.equal(res.cancelled, true);
});

test('Part 3 Safety 5: Photo changed since backup fails live hash match and deletes nothing', async () => {
  let deleted = 0;
  const phoneCurrentHash = 'new-edited-hash';
  const res = await executeFreeUpSpace({
    candidates: [{ id: '5', filename: 'edited.jpg', sha256: 'old-backup-hash', hasLocalPhoneCopy: true, storageStatus: 'vault and host', localSizeBytes: 500 }],
    verifyLiveHashFn: async (photo) => photo.sha256 === phoneCurrentHash,
    requestAndroidConfirmFn: async () => true,
    moveToTrashFn: async () => { deleted += 1; },
  });
  assert.equal(deleted, 0);
  assert.equal(res.skipped.length, 1);
});
