import { ITEM_STATUSES } from './itemStatus.js';
import { restoreDateTakenInFile } from './metadata.js';
import { isRedundantSafe } from './redundancy.js';

export const FREE_SPACE_BATCH_SIZE = 50;

const CONFIRMED_ON_HOST_STATUSES = new Set([
  ITEM_STATUSES.VAULT_AND_HOST,
  ITEM_STATUSES.HOST_ONLY,
]);

/**
 * A photo counts as "safe" ONLY with 2 or more verified copies (e.g. Host + vault, or 2 Hosts).
 */
export function isPhotoSafe(photo) {
  if (!photo || photo.corrupted || photo.halfUploaded || photo.hostDeleted) return false;
  if (Array.isArray(photo.hostIds) || typeof photo.inVault === 'boolean') {
    return isRedundantSafe(photo);
  }
  return photo.storageStatus === ITEM_STATUSES.VAULT_AND_HOST;
}

/**
 * Filter photos eligible for "Free up space":
 * Must exist on the phone, have a SHA-256 hash, and have >= 2 verified copies.
 */
export function getFreeUpSpaceCandidates(photos) {
  return (photos || []).filter(
    (p) =>
      Boolean(p.hasLocalPhoneCopy) &&
      Boolean(p.sha256) &&
      CONFIRMED_ON_HOST_STATUSES.has(p.storageStatus) &&
      isPhotoSafe(p)
  );
}

/**
 * Restore selected photos back to the phone gallery with original dateTaken and album names.
 */
export async function restoreSelectedPhotos({
  selectedPhotos,
  albums = [],
  decryptOriginalFn,
  saveToGalleryFn,
}) {
  const albumMap = new Map((albums || []).map((a) => [a.id, a.name]));
  const restored = [];

  for (const photo of selectedPhotos) {
    const rawBlob = await decryptOriginalFn(photo);
    const datedBlob = photo.isVideo
      ? rawBlob
      : await restoreDateTakenInFile(rawBlob, photo);

    const albumNames = (photo.albumIds || [])
      .map((id) => albumMap.get(id))
      .filter(Boolean);

    await saveToGalleryFn({
      blob: datedBlob,
      filename: photo.filename || 'photo',
      dateTaken: photo.dateTaken || null,
      albumNames,
    });

    restored.push({
      id: photo.id,
      filename: photo.filename,
      dateTaken: photo.dateTaken,
      albumNames,
    });
  }

  return restored;
}

/**
 * Build the warning summary listing exactly what will be removed from the phone.
 */
export function buildFreeUpSpaceWarning(candidates) {
  const items = candidates.map((p) => ({
    id: p.id,
    filename: p.filename || 'photo',
    sizeBytes: p.localSizeBytes || 0,
    dateTaken: p.dateTaken || null,
    storageStatus: p.storageStatus,
  }));
  const totalBytes = items.reduce((sum, item) => sum + item.sizeBytes, 0);
  return { items, totalBytes };
}

/**
 * Execute "Free up space" safely in batches of 50:
 * 1. Fail-safe: if offline, missing hash, or any verification error -> delete nothing for that item/batch.
 * 2. Re-verify SHA-256 live (no cached results) before EACH batch of 50.
 * 3. Ask Android's own confirmation before removing.
 * 4. Move deleted phone copies to Trash/Recycle Bin (never permanent delete).
 */
export async function executeFreeUpSpace({
  candidates,
  batchSize = FREE_SPACE_BATCH_SIZE,
  isOnlineFn = () => true,
  verifyLiveHashFn,
  requestAndroidConfirmFn,
  moveToTrashFn,
}) {
  if (!isOnlineFn()) {
    return {
      deletedIds: [],
      skipped: (candidates || []).map((c) => ({ id: c.id, filename: c.filename, reason: 'Offline' })),
      batchesProcessed: 0,
      cancelled: false,
      abortedOffline: true,
    };
  }

  const deletedIds = [];
  const skipped = [];
  let batchesProcessed = 0;
  let cancelled = false;
  let abortedOffline = false;

  for (let i = 0; i < candidates.length; i += batchSize) {
    if (!isOnlineFn()) {
      abortedOffline = true;
      break;
    }

    const batch = candidates.slice(i, i + batchSize);
    const verifiedBatch = [];

    for (const photo of batch) {
      if (!photo.sha256) {
        skipped.push({ id: photo.id, filename: photo.filename, reason: 'Missing SHA-256 hash' });
        continue;
      }
      try {
        const ok = await verifyLiveHashFn(photo);
        if (ok === true) {
          verifiedBatch.push(photo);
        } else {
          skipped.push({ id: photo.id, filename: photo.filename, reason: 'Live hash check failed' });
        }
      } catch (err) {
        skipped.push({
          id: photo.id,
          filename: photo.filename,
          reason: err?.message || 'Verification error',
        });
      }
    }

    if (verifiedBatch.length === 0) continue;

    const confirmedByAndroid = await requestAndroidConfirmFn(verifiedBatch, batchesProcessed + 1);
    if (!confirmedByAndroid) {
      cancelled = true;
      break;
    }

    batchesProcessed++;
    for (const photo of verifiedBatch) {
      await moveToTrashFn(photo);
      deletedIds.push(photo.id);
    }
  }

  return { deletedIds, skipped, batchesProcessed, cancelled, abortedOffline };
}

/**
 * "Test restore": picks up to 5 random photos, restores/decrypts them,
 * and compares them byte-for-byte against their original bytes.
 */
export async function testRestoreRandomFive({
  photos,
  count = 5,
  decryptOriginalFn,
  getOriginalBytesFn,
}) {
  const pool = (photos || []).filter((p) => !p.trashed);
  const shuffled = [...pool].sort(() => Math.random() - 0.5);
  const sample = shuffled.slice(0, Math.min(count, shuffled.length));

  const failedIds = [];
  for (const photo of sample) {
    try {
      const restoredBlob = await decryptOriginalFn(photo);
      const restoredBytes = new Uint8Array(await restoredBlob.arrayBuffer());
      const originalBytes = new Uint8Array(await getOriginalBytesFn(photo));

      if (restoredBytes.length !== originalBytes.length) {
        failedIds.push(photo.id);
        continue;
      }
      let match = true;
      for (let i = 0; i < restoredBytes.length; i++) {
        if (restoredBytes[i] !== originalBytes[i]) {
          match = false;
          break;
        }
      }
      if (!match) failedIds.push(photo.id);
    } catch {
      failedIds.push(photo.id);
    }
  }

  return {
    testedCount: sample.length,
    passedCount: sample.length - failedIds.length,
    failedIds,
    allPassed: failedIds.length === 0,
  };
}
