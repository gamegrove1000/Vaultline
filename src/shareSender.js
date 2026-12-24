import { unlockAccountKey } from './crypto.js';
import { requestTransferToLaptop } from './transferCommands.js';
import { UploadManager } from './uploadManager.js';
import { supabase } from './supabaseClient.js';

/**
 * Unified send pipeline used by both the gallery selection bar ("Send to laptop")
 * and Upload batches. Never deletes anything from the phone.
 * Delegates file batches to UploadManager (single PUT <= 20 MB, 8 MB 3-parallel multipart > 20 MB,
 * parallel original + preview, adaptive concurrency, 1 MB Web Worker slicing, watchdogs & retries).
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
  fetchFn = fetch,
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

  // Case B: Sending new File objects through the fast UploadManager pipeline
  if (!files.length) return results;
  const resolvedKey =
    accountKey instanceof Uint8Array && accountKey.length === 32
      ? accountKey
      : (await unlockAccountKey(password)).accountKey;

  let cachedUserId = null;
  let cachedJwt = null;
  if (supabase?.auth) {
    try {
      const { data } = await supabase.auth.getSession();
      cachedUserId = data?.session?.user?.id || null;
      cachedJwt = data?.session?.access_token || null;
    } catch {}
  }

  const manager = new UploadManager({
    workerUrl,
    getAccessToken: async () => cachedJwt,
    getUserId: async () => cachedUserId,
    getAccountKey: () => resolvedKey,
    destination,
    familyLaptopId,
    familyClient,
    queueStorage,
    fetchFn,
    onStateChange: (snap) => {
      onProgress({
        current: snap.stats.completed + snap.stats.active,
        total: snap.stats.total,
        snapshot: snap,
      });
    },
  });

  await manager.enqueueFiles(files, { destination, familyLaptopId });
  const finalSnap = await manager.start();

  results.sent = finalSnap.stats.done;
  results.skippedDuplicates = finalSnap.stats.skipped;
  results.failed = finalSnap.items
    .filter((it) => it.status === 'failed')
    .map((it) => ({ id: it.id, filename: it.filename, error: it.error }));

  if (results.failed.length > 0) {
    results.message = `${results.failed.length} photos did not go through. Tap to try again`;
  } else if (destination === 'phone') {
    results.message = `${results.sent} photos are safe on this phone.`;
  } else {
    results.message = hostOnline
      ? `${results.sent} photos are safe in the cloud and moving to your laptop.`
      : `${results.sent} photos are safe in the cloud. They will move when the laptop turns on.`;
  }
  return results;
}
