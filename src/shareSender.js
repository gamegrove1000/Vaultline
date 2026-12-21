import { deriveKeyWithSalt, encryptMetadata, encryptImageFile } from './crypto.js';
import { extractPhotoMetadata, createPhotoThumbnail } from './metadata.js';
import { uploadEncryptedStreamToR2 } from './r2Upload.js';
import { ITEM_STATUSES } from './itemStatus.js';
import { requestTransferToLaptop } from './transferCommands.js';
import { perfTracker } from './perfMonitor.js';
import { supabase } from './supabaseClient.js';

/**
 * Unified send pipeline used by both the gallery selection bar ("Send to laptop")
 * and shared batches. Never deletes anything from the phone.
 * Scopes R2 object paths per user (`users/<uid>/...`) and syncs item index to the real backend.
 */
export async function sendItemsToDestination({
  files = [],
  existingItemIds = [],
  password = null,
  accountKey = null,
  destination = 'personal',
  familyLaptopId = null,
  familyClient = null,
  hostOnline = false,
  queueStorage,
  workerUrl = typeof import.meta !== 'undefined' ? import.meta.env?.VITE_WORKER_URL : '',
  onProgress = () => {},
}) {
  const results = { sent: 0, skippedDuplicates: 0, failed: [], destination };

  // Case A: Sending already-stored gallery items to the laptop
  if (existingItemIds.length > 0) {
    if (familyClient) {
      await familyClient.sendTransferCommand({ targetLaptopId: familyLaptopId, itemIds: existingItemIds, hostOnline }).catch(() => {});
    }
    const res = await requestTransferToLaptop({ itemIds: existingItemIds, hostOnline });
    results.sent = existingItemIds.length;
    results.message = hostOnline
      ? `${existingItemIds.length} photos are moving to your laptop.`
      : 'Your photos are waiting safely and will move when the laptop turns on.';
    results.transferResponse = res;
    return results;
  }

  // Case B: Sending new File objects through VLT3 encrypt + dedupe + chunked upload
  if (!files.length) return results;
  const keyInfo = accountKey ? { accountKey } : await deriveKeyWithSalt(password);
  const existing = queueStorage ? await queueStorage.getAllVaultItems() : [];
  const seenHashes = new Set(existing.map((i) => i.sha256).filter(Boolean));

  let userId = null;
  let jwt = null;
  if (supabase?.auth) {
    try {
      const { data } = await supabase.auth.getSession();
      userId = data?.session?.user?.id || null;
      jwt = data?.session?.access_token || null;
    } catch {}
  }

  for (let i = 0; i < files.length; i += 1) {
    const f = files[i];
    onProgress({ current: i + 1, total: files.length });
    try {
      const meta = await perfTracker.timeStage('hash', () => extractPhotoMetadata(f));
      const hashKey = meta.sha256 || `${f.name}:${f.size}:${f.lastModified}`;
      if (seenHashes.has(hashKey)) {
        results.skippedDuplicates += 1;
        continue;
      }
      const thumbBlob = await perfTracker.timeStage('makePreview', () => createPhotoThumbnail(f));
      const encMeta = await perfTracker.timeStage('encrypt', () => encryptMetadata(meta, null, keyInfo));
      const encThumb = thumbBlob
        ? (await perfTracker.timeStage('encrypt', () => encryptImageFile(new File([thumbBlob], 'thumb.jpg', { type: 'image/jpeg' }), null, keyInfo))).encryptedBlob
        : null;
      const id = `ph-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      let r2Key = null;
      if (workerUrl && destination !== 'phone') {
        r2Key = userId ? `users/${userId}/${id}.vlt3` : `${id}.vlt3`;
        await perfTracker.timeStage('upload', () =>
          uploadEncryptedStreamToR2({
            file: f,
            password: null,
            prederived: keyInfo,
            workerUrl,
            workerToken: jwt || (typeof import.meta !== 'undefined' && import.meta.env?.VITE_WORKER_TOKEN) || '',
            objectKey: r2Key,
          })
        );
      }

      if (familyClient && userId && destination !== 'phone') {
        const up = await familyClient.upsertVaultItem({
          id,
          sha256: hashKey,
          size_bytes: f.size,
          storage_status: ITEM_STATUSES.VAULT_ONLY,
          destination,
          family_laptop_id: destination === 'family' ? familyLaptopId : null,
          r2_key: r2Key,
        });
        if (up?.quotaExceeded) {
          results.failed.push({ index: i, error: up.message });
          results.message = up.message;
          break;
        }
      }

      if (queueStorage) {
        await queueStorage.saveVaultItem({
          id,
          sha256: hashKey,
          localSizeBytes: f.size,
          mediaType: f.type?.startsWith('video/') ? 'video' : 'image',
          filename: f.name,
          storageStatus: ITEM_STATUSES.VAULT_ONLY,
          r2Key,
          encryptedThumbBlob: encThumb,
          encryptedMetadataBlob: encMeta,
          displayDateTaken: meta.dateTaken,
          createdAt: Date.now(),
        });
      }
      seenHashes.add(hashKey);
      results.sent += 1;
      perfTracker.markItemDone();
    } catch (err) {
      results.failed.push({ index: i, error: err?.message || 'Upload failed' });
    }
  }

  if (!results.message) {
    if (results.failed.length > 0) {
      results.message = `${results.failed.length} photos did not go through. Tap to try again`;
    } else if (destination === 'phone') {
      results.message = `${results.sent} photos are safe on this phone.`;
    } else {
      results.message = hostOnline
        ? `${results.sent} photos are safe in the cloud and moving to your laptop.`
        : `${results.sent} photos are safe in the cloud. They will move when the laptop turns on.`;
    }
  }
  return results;
}
