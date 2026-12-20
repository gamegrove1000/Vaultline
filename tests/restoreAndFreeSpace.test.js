import test from 'node:test';
import assert from 'node:assert/strict';
import exifr from 'exifr';
import { ITEM_STATUSES } from '../src/itemStatus.js';
import {
  getFreeUpSpaceCandidates,
  restoreSelectedPhotos,
  buildFreeUpSpaceWarning,
  executeFreeUpSpace,
} from '../src/restoreAndFreeSpace.js';

test('restoreSelectedPhotos restores original dateTaken and album names', async () => {
  const minimalJpeg = new Uint8Array([
    0xff, 0xd8,
    0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
    0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00,
    0xff, 0xd9,
  ]);
  const saved = [];
  const originalDate = new Date(2022, 6, 4, 12, 30, 0).toISOString();

  await restoreSelectedPhotos({
    selectedPhotos: [
      {
        id: 'p1',
        filename: 'trip.jpg',
        dateTaken: originalDate,
        albumIds: ['alb-1'],
        isVideo: false,
      },
    ],
    albums: [{ id: 'alb-1', name: 'Summer' }],
    decryptOriginalFn: async () => new Blob([minimalJpeg], { type: 'image/jpeg' }),
    saveToGalleryFn: async (entry) => saved.push(entry),
  });

  assert.equal(saved.length, 1);
  assert.equal(saved[0].filename, 'trip.jpg');
  assert.deepEqual(saved[0].albumNames, ['Summer']);

  const parsed = await exifr.parse(new Uint8Array(await saved[0].blob.arrayBuffer()), { exif: true });
  assert.equal(parsed.DateTimeOriginal.getFullYear(), 2022);
  assert.equal(parsed.DateTimeOriginal.getMonth(), 6);
  assert.equal(parsed.DateTimeOriginal.getDate(), 4);
});

test('getFreeUpSpaceCandidates only includes phone photos confirmed on Host', () => {
  const photos = [
    { id: '1', sha256: 's1', hasLocalPhoneCopy: true, storageStatus: ITEM_STATUSES.UPLOADING },
    { id: '2', sha256: 's2', hasLocalPhoneCopy: true, storageStatus: ITEM_STATUSES.VAULT_ONLY },
    { id: '3', sha256: 's3', hasLocalPhoneCopy: true, storageStatus: ITEM_STATUSES.VAULT_AND_HOST, localSizeBytes: 500 },
    { id: '4', sha256: 's4', hasLocalPhoneCopy: false, storageStatus: ITEM_STATUSES.HOST_ONLY, localSizeBytes: 700 },
    { id: '5', sha256: 's5', hasLocalPhoneCopy: true, storageStatus: ITEM_STATUSES.HOST_ONLY, hostIds: ['h1', 'h2'], localSizeBytes: 300 },
  ];

  const eligible = getFreeUpSpaceCandidates(photos);
  assert.deepEqual(eligible.map((p) => p.id), ['3', '5']);

  const warning = buildFreeUpSpaceWarning(eligible);
  assert.equal(warning.totalBytes, 800);
  assert.equal(warning.items.length, 2);
});

test('executeFreeUpSpace re-verifies Host hash and requires Android confirmation before deleting', async () => {
  const candidates = [
    { id: 'bad', filename: 'bad.jpg', sha256: 'bad' },
    { id: 'good', filename: 'good.jpg', sha256: 'good' },
  ];

  const trashed = [];
  // Case 1: User declines Android confirmation -> nothing deleted
  const cancelledRes = await executeFreeUpSpace({
    candidates,
    verifyLiveHashFn: async (p) => p.id === 'good',
    requestAndroidConfirmFn: async () => false,
    moveToTrashFn: async (p) => trashed.push(p.id),
  });
  assert.equal(cancelledRes.cancelled, true);
  assert.equal(trashed.length, 0);
  assert.equal(cancelledRes.skipped.length, 1);

  // Case 2: User confirms Android dialog -> only 'good' (verified on Host) is moved to Trash
  const okRes = await executeFreeUpSpace({
    candidates,
    verifyLiveHashFn: async (p) => p.id === 'good',
    requestAndroidConfirmFn: async (verified) => {
      assert.deepEqual(verified.map((v) => v.id), ['good']);
      return true;
    },
    moveToTrashFn: async (p) => trashed.push(p.id),
  });
  assert.equal(okRes.cancelled, false);
  assert.deepEqual(trashed, ['good']);
  assert.deepEqual(okRes.deletedIds, ['good']);
});
