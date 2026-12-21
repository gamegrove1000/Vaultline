import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  unlockAccountKey,
  encryptImageFile,
  decryptImageBlob,
  encryptMetadata,
  decryptMetadata,
  upgradeOldFileToVlt3,
  setLegacyPerFileArgon2Flag,
  wipeSessionKey,
} from '../src/crypto.js';
import {
  buildQuickFingerprint,
  computeAdaptiveConcurrency,
  canRunBackgroundVideoProxy,
  runFastUploadPipeline,
  MAX_IN_FLIGHT_BYTES,
} from '../src/fastUploadPipeline.js';
import { buildBigImportPlan, BigImportController, DEFAULT_CLOUD_LIMIT_BYTES } from '../src/bigImport.js';
import { getVisibleRowRange, buildJustifiedVirtualRows, groupPhotosByMonthYear } from '../src/galleryLogic.js';
import { getFreeUpSpaceCandidates } from '../src/restoreAndFreeSpace.js';
import { buildSanitizedCrashReport } from '../src/accountDeletion.js';
import { ITEM_STATUSES } from '../src/itemStatus.js';

test('Part 1 Golden-File & Tamper Tests: VLT2/VLTM legacy files open, VLT3 rejects tampered/wrong-key/truncated, upgrade verifies hash', async () => {
  const password = 'golden-test-password-99';
  const payload = new Uint8Array(16 * 1024);
  for (let i = 0; i < payload.length; i += 1) payload[i] = i % 251;
  const origFile = new File([payload], 'golden.jpg', { type: 'image/jpeg' });

  // 1. Create legacy VLT2 & VLTM using legacy flag
  setLegacyPerFileArgon2Flag(true);
  const { encryptedBlob: legacyV2 } = await encryptImageFile(origFile, password);
  const legacyMeta = await encryptMetadata({ filename: 'golden.jpg', dateTaken: '2026-01-01' }, password);
  setLegacyPerFileArgon2Flag(false);

  // Legacy files decrypt identically with new code
  const decLegacy = await decryptImageBlob(legacyV2, password);
  assert.deepEqual(new Uint8Array(await decLegacy.arrayBuffer()), payload);
  const decLegacyMeta = await decryptMetadata(legacyMeta, password);
  assert.equal(decLegacyMeta.filename, 'golden.jpg');

  // 2. Unlock ONCE with Argon2id MODERATE and encrypt as VLT3 + VLM3
  const { accountKey } = await unlockAccountKey(password);
  const { encryptedBlob: v3Blob } = await encryptImageFile(origFile, null, { accountKey });
  const v3Magic = new TextDecoder().decode(new Uint8Array(await v3Blob.slice(0, 4).arrayBuffer()));
  assert.equal(v3Magic, 'VLT3');

  const decV3 = await decryptImageBlob(v3Blob, accountKey);
  assert.deepEqual(new Uint8Array(await decV3.arrayBuffer()), payload);

  const v3Meta = await encryptMetadata({ filename: 'golden-v3.jpg' }, null, { accountKey });
  const decV3Meta = await decryptMetadata(v3Meta, accountKey);
  assert.equal(decV3Meta.filename, 'golden-v3.jpg');

  // 3. Tamper test: 1-byte flip fails
  const tampered = new Uint8Array(await v3Blob.arrayBuffer());
  tampered[tampered.length - 5] ^= 0xff;
  await assert.rejects(() => decryptImageBlob(new Blob([tampered]), accountKey), /Wrong key or corrupted/);

  // 4. Wrong key fails
  const wrongKey = new Uint8Array(32).fill(7);
  await assert.rejects(() => decryptImageBlob(v3Blob, wrongKey), /Wrong key or corrupted/);

  // 5. Truncated file fails
  const truncated = v3Blob.slice(0, Math.floor(v3Blob.size / 2));
  await assert.rejects(() => decryptImageBlob(truncated, accountKey), /Wrong key or corrupted/);

  // 6. Optional background upgrade verifies hash match
  const upg = await upgradeOldFileToVlt3({ oldBlob: legacyV2, password, accountKey });
  assert.equal(upg.verified, true);
  assert.equal(upg.format, 'VLT3');
  const decUpg = await decryptImageBlob(upg.upgradedBlob, accountKey);
  assert.deepEqual(new Uint8Array(await decUpg.arrayBuffer()), payload);

  // 7. Wipe key zeroes memory
  wipeSessionKey(accountKey);
  assert.ok(accountKey.every((b) => b === 0));
});

test('Part 3 & 4 & 5 Scale Tests: 10, 1,000, and 20,000 fake photos + 5 large videos + battery/Wi-Fi/restart/5GB cloud limit', async () => {
  const { accountKey } = await unlockAccountKey('scale-test-pw');

  // Adaptive concurrency & battery rules
  assert.deepEqual(computeAdaptiveConcurrency({ onWifi: true, batteryPct: 80 }), { concurrency: 4, pausedReason: null });
  assert.deepEqual(computeAdaptiveConcurrency({ onWifi: false, batteryPct: 80 }), { concurrency: 2, pausedReason: null });
  assert.deepEqual(computeAdaptiveConcurrency({ onWifi: true, batteryPct: 18 }), { concurrency: 1, pausedReason: null });
  assert.deepEqual(computeAdaptiveConcurrency({ onWifi: true, batteryPct: 15, charging: false }), { concurrency: 0, pausedReason: 'battery_low' });
  assert.equal(canRunBackgroundVideoProxy({ charging: true, bulkImportActive: true }), false);
  assert.equal(canRunBackgroundVideoProxy({ charging: true, bulkImportActive: false }), true);

  // 10 fake photos + 5 large fake videos (no ffmpeg.wasm proxy, bounded <= 64 MB memory)
  const batch15 = [
    ...Array.from({ length: 10 }, (_, i) => ({
      id: `p-${i}`,
      filename: `photo_${i}.jpg`,
      sizeBytes: 32 * 1024,
      dateTaken: 1700000000000 + i * 1000,
      mimeType: 'image/jpeg',
    })),
    ...Array.from({ length: 5 }, (_, i) => ({
      id: `v-${i}`,
      filename: `video_${i}.mp4`,
      sizeBytes: 25 * 1024 * 1024, // 25 MB metadata size
      dateTaken: 1700000500000 + i * 1000,
      mimeType: 'video/mp4',
      file: new File([new Uint8Array(4096)], `video_${i}.mp4`, { type: 'video/mp4' }),
    })),
  ];

  const uploadedIds = new Set();
  const res15 = await runFastUploadPipeline({
    items: batch15,
    accountKey,
    hashFn: async (it) => createHash('sha256').update(it.id).digest('hex'),
    previewFn: async () => new Blob([new Uint8Array(512)], { type: 'image/jpeg' }),
    uploadFn: async ({ uploadId }) => { uploadedIds.add(uploadId); },
  });
  assert.equal(res15.uploaded, 15);
  assert.equal(uploadedIds.size, 15);
  assert.ok(res15.peakInFlightBytes <= MAX_IN_FLIGHT_BYTES);

  // 1,000 fake photos quick fingerprint skip + 20,000 fake photo virtual gallery speed
  const knownFp = new Set();
  const fake1000 = Array.from({ length: 1000 }, (_, i) => {
    const it = { id: `m-${i}`, filename: `img_${i}.jpg`, sizeBytes: 1024 * 1024, dateTaken: 1700000000000 + i };
    knownFp.add(buildQuickFingerprint(it));
    return it;
  });
  const tSkipStart = performance.now();
  const resSkip = await runFastUploadPipeline({
    items: fake1000,
    accountKey,
    knownFingerprints: knownFp,
    hashFn: async () => { throw new Error('Should not hash already-fingerprinted items'); },
    uploadFn: async () => {},
  });
  assert.equal(resSkip.skippedByFingerprint, 1000);
  assert.ok(performance.now() - tSkipStart < 500);

  // 20,000 fake photos virtual gallery layout
  const fake20k = Array.from({ length: 20000 }, (_, i) => ({
    id: `g-${i}`,
    filename: `IMG_${i}.jpg`,
    dateTaken: new Date(2026, i % 12, (i % 28) + 1).toISOString(),
    width: 1200,
    height: 900,
  }));
  const tGalStart = performance.now();
  const groups = groupPhotosByMonthYear(fake20k);
  const { rows } = buildJustifiedVirtualRows(groups, 360, 120, 4);
  const visibleRows = getVisibleRowRange(rows, 0, 720, 3);
  const galMs = performance.now() - tGalStart;
  assert.ok(visibleRows.length > 0 && visibleRows.length < 40, `Virtual gallery only renders visible rows (got ${visibleRows.length})`);
  assert.ok(galMs < 1500, `20k gallery first screen took ${galMs.toFixed(1)} ms (must be < 1500 ms)`);

  // 200 GB First Big Import plan + 5 GB cloud waiting safety limit + restart resume
  const plan200 = buildBigImportPlan({ photoCount: 40000, videoCount: 500, totalBytes: 200 * 1024 ** 3 });
  assert.match(plan200.advice, /connect your phone to your laptop/i);
  assert.ok(plan200.options.usb && plan200.options.wifi && plan200.options.internet);

  const memStore = new Map();
  const fakeStorage = {
    getItem: (k) => memStore.get(k) ?? null,
    setItem: (k, v) => memStore.set(k, v),
    removeItem: (k) => memStore.delete(k),
  };
  const ctrl = new BigImportController({ mode: 'internet', cloudLimitBytes: DEFAULT_CLOUD_LIMIT_BYTES, storage: fakeStorage });

  // Simulate cloud limit pause at 5 GB
  const bigItems = [
    { id: 'b1', filename: 'a.mp4', sizeBytes: 3 * 1024 ** 3, file: new File([new Uint8Array(64)], 'a.mp4') },
    { id: 'b2', filename: 'b.mp4', sizeBytes: 3 * 1024 ** 3, file: new File([new Uint8Array(64)], 'b.mp4') },
  ];
  const pauseRes = await ctrl.run({
    items: bigItems,
    accountKey,
    hashFn: async (it) => createHash('sha256').update(it.id).digest('hex'),
    uploadFn: async () => {},
  });
  assert.equal(pauseRes.pausedReason, 'cloud_limit_reached');
  assert.match(pauseRes.userMessage, /cloud is full of waiting photos/i);

  // Restart resume: b1 is already in checkpoint, only b2 runs when cloud has room
  const ctrlAfterRestart = new BigImportController({ mode: 'internet', cloudLimitBytes: DEFAULT_CLOUD_LIMIT_BYTES, storage: fakeStorage });
  const resumeRes = await ctrlAfterRestart.run({
    items: bigItems,
    accountKey,
    cloudWaitingBytes: 0,
    hashFn: async (it) => createHash('sha256').update(it.id).digest('hex'),
    uploadFn: async () => {},
  });
  assert.equal(resumeRes.skippedByHash, 1);
  assert.equal(resumeRes.uploaded, 1);

  // Safety checks: Free up space still refuses unverified photos; crash report never leaks keys/filenames
  const candidates = getFreeUpSpaceCandidates([
    { id: 'u1', hasLocalPhoneCopy: true, storageStatus: ITEM_STATUSES.VAULT_ONLY },
    { id: 's1', hasLocalPhoneCopy: true, storageStatus: ITEM_STATUSES.VAULT_AND_HOST, sha256: 'abc' },
  ]);
  assert.deepEqual(candidates.map((c) => c.id), ['s1']);
  const safeCrash = buildSanitizedCrashReport([{ message: 'Failed on secret_family.jpg' }]);
  assert.doesNotMatch(safeCrash, /secret_family\.jpg/);

  wipeSessionKey(accountKey);
});
