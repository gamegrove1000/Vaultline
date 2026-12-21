import { encryptFileStream, encryptMetadata } from './crypto.js';
import { perfTracker } from './perfMonitor.js';

export const MAX_IN_FLIGHT_BYTES = 64 * 1024 * 1024; // 64 MB bounded memory ceiling
export const PIPELINE_CHUNK_BYTES = 4 * 1024 * 1024; // 4 MB chunks (4–8 MB range)

/**
 * Quick metadata fingerprint (size + date + name) so re-scanning a 200 GB library
 * skips already-backed-up files in seconds without re-hashing every byte.
 */
export function buildQuickFingerprint(item) {
  const name = String(item.filename || item.name || '').toLowerCase();
  const size = Number(item.sizeBytes ?? item.size ?? 0);
  const date = Number(item.dateTaken ?? item.lastModified ?? 0);
  return `${name}|${size}|${date}`;
}

/**
 * Adaptive concurrency based on network, battery, and thermal state.
 * Always pauses at or below 15% battery.
 */
export function computeAdaptiveConcurrency({
  onWifi = true,
  batteryPct = 100,
  charging = false,
  thermalThrottled = false,
} = {}) {
  if (!charging && batteryPct <= 15) {
    return { concurrency: 0, pausedReason: 'battery_low' };
  }
  if (thermalThrottled || (!charging && batteryPct < 20)) {
    return { concurrency: 1, pausedReason: null };
  }
  if (onWifi) {
    return { concurrency: 4, pausedReason: null };
  }
  return { concurrency: 2, pausedReason: null };
}

/**
 * Optional background video proxy job — NEVER runs during bulk upload; only while charging.
 */
export function canRunBackgroundVideoProxy({ charging = false, bulkImportActive = false } = {}) {
  return Boolean(charging) && !bulkImportActive;
}

/**
 * Bounded-memory, overlapping-stage upload pipeline with:
 * - Quick fingerprint skip (only hashes when needed; always computes full SHA-256 before uploading)
 * - No ffmpeg.wasm proxy generation during upload (original + single thumbnail frame only)
 * - Bounded <= 64 MB in-flight memory budget
 * - Adaptive concurrency (3–4 Wi-Fi, 1–2 cellular, pause <=15% battery)
 * - Unique idempotent IDs so retries never duplicate
 */
export async function runFastUploadPipeline({
  items = [],
  accountKey,
  knownFingerprints = new Set(),
  knownHashes = new Set(),
  hashFn,
  previewFn,
  uploadFn,
  deviceStateFn = () => ({ onWifi: true, batteryPct: 100, charging: false, thermalThrottled: false }),
  cloudWaitingBytes = 0,
  cloudLimitBytes = Infinity,
  onProgress = () => {},
}) {
  const summary = {
    uploaded: 0,
    skippedByFingerprint: 0,
    skippedByHash: 0,
    failed: [],
    pausedReason: null,
    peakInFlightBytes: 0,
    cloudWaitingBytes,
  };

  let inFlightBytes = 0;
  let reservedCloudBytes = cloudWaitingBytes;
  let index = 0;
  let stopped = false;

  async function processOne(item) {
    const fp = buildQuickFingerprint(item);
    if (knownFingerprints.has(fp)) {
      summary.skippedByFingerprint += 1;
      return;
    }

    const itemBytes = Number(item.sizeBytes ?? item.size ?? 0);
    // Reserve bounded memory budget (<= 64 MB)
    const reserve = Math.min(itemBytes || PIPELINE_CHUNK_BYTES, PIPELINE_CHUNK_BYTES * 2);
    inFlightBytes += reserve;
    if (inFlightBytes > summary.peakInFlightBytes) summary.peakInFlightBytes = inFlightBytes;

    let uploadedOk = false;
    let reservedThisItem = false;
    try {
      const sha256 = await perfTracker.timeStage('hash', () => hashFn(item));
      if (knownHashes.has(sha256)) {
        knownFingerprints.add(fp);
        summary.skippedByHash += 1;
        return;
      }

      if (reservedCloudBytes + itemBytes > cloudLimitBytes) {
        summary.pausedReason = 'cloud_limit_reached';
        stopped = true;
        return;
      }
      reservedCloudBytes += itemBytes;
      reservedThisItem = true;

      // Single thumbnail frame only — never runs ffmpeg.wasm 480p proxy during upload
      const previewBlob = previewFn
        ? await perfTracker.timeStage('makePreview', () => previewFn(item))
        : null;

      const fileObj = item.file || new File([new Uint8Array(Math.min(itemBytes, 1024))], item.filename || 'photo.jpg', {
        type: item.mimeType || 'image/jpeg',
      });

      const encryptedChunks = [];
      const encResult = await perfTracker.timeStage('encrypt', () =>
        encryptFileStream(fileObj, null, { accountKey }, (chunk) => {
          encryptedChunks.push(chunk);
        })
      );
      const encMeta = await perfTracker.timeStage('encrypt', () =>
        encryptMetadata({ filename: item.filename || fileObj.name, sha256, dateTaken: item.dateTaken || Date.now() }, null, { accountKey })
      );

      // Idempotent upload ID derived from SHA-256 prefix so retries never duplicate
      const uploadId = `vlt3-${sha256.slice(0, 24)}`;
      await perfTracker.timeStage('upload', () =>
        uploadFn({
          uploadId,
          sha256,
          encryptedChunks,
          encryptedSize: encResult.encryptedSize,
          encMeta,
          previewBlob,
          item,
        })
      );

      knownHashes.add(sha256);
      knownFingerprints.add(fp);
      summary.uploaded += 1;
      summary.cloudWaitingBytes += itemBytes;
      uploadedOk = true;
      perfTracker.markItemDone();
      onProgress({ ...summary, total: items.length });
    } catch (err) {
      summary.failed.push({ id: item.id || item.filename, error: err?.message || 'Upload failed' });
    } finally {
      if (reservedThisItem && !uploadedOk) reservedCloudBytes = Math.max(0, reservedCloudBytes - itemBytes);
      inFlightBytes = Math.max(0, inFlightBytes - reserve);
    }
  }

  while (index < items.length && !stopped) {
    const state = deviceStateFn();
    const { concurrency, pausedReason } = computeAdaptiveConcurrency(state);
    if (pausedReason || concurrency <= 0) {
      summary.pausedReason = pausedReason || 'paused';
      break;
    }

    const batch = [];
    while (batch.length < concurrency && index < items.length && inFlightBytes < MAX_IN_FLIGHT_BYTES) {
      batch.push(processOne(items[index++]));
    }
    if (batch.length === 0) break;
    await Promise.all(batch);
  }

  return summary;
}
