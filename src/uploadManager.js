import { encryptImageFile, encryptMetadata } from './crypto.js';
import { extractPhotoMetadata, createPhotoThumbnail } from './metadata.js';
import { hashAndLockFileOffThread } from './uploadCryptoClient.js';
import { uploadLockedBlobToR2, SMALL_REQUEST_TIMEOUT_MS, LARGE_PART_TIMEOUT_MS } from './r2Upload.js';
import { computeAdaptiveConcurrency } from './fastUploadPipeline.js';
import { ITEM_STATUSES } from './itemStatus.js';
import { perfTracker } from './perfMonitor.js';
import { getNativeThumbnailBlob, triggerNativeBackupNow } from './photoLibrary.js';

export const DEFAULT_BACKOFF_MS = [1000, 3000, 8000];
export const DEFAULT_STEP_WATCHDOG_MS = 20000;
export const DEFAULT_STALL_NOTICE_MS = 20000;
export const LONG_RUN_ITEM_THRESHOLD = 10;
export const LONG_RUN_BYTES_THRESHOLD = 50 * 1024 * 1024;

export function buildIdempotentObjectKeys(userId, sha256) {
  const prefix = String(sha256 || '').slice(0, 32);
  if (!userId) {
    return {
      originalKey: `${prefix}.vlt3`,
      previewKey: `${prefix}.thumb.vlt3`,
    };
  }
  return {
    originalKey: `u/${userId}/${prefix}.vlt3`,
    previewKey: `u/${userId}/${prefix}.thumb.vlt3`,
  };
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const e = new Error('Upload cancelled');
      e.name = 'AbortError';
      return reject(e);
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      const e = new Error('Upload cancelled');
      e.name = 'AbortError';
      reject(e);
    };
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

/**
 * Runs an async step with a no-progress watchdog (default 20s).
 * Calling `heartbeat()` resets the timer whenever bytes or slices advance.
 */
export async function withStepWatchdog(stepName, timeoutMs, fn, signal = null) {
  let timer = null;
  let settled = false;
  return new Promise((resolve, reject) => {
    const clear = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      signal?.removeEventListener?.('abort', onAbort);
    };
    const failTimeout = () => {
      if (settled) return;
      settled = true;
      clear();
      const err = new Error(`${stepName} timed out after ${Math.round(timeoutMs / 1000)}s`);
      err.name = 'TimeoutError';
      err.isTimeout = true;
      err.step = stepName;
      reject(err);
    };
    const resetTimer = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(failTimeout, timeoutMs);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      clear();
      const err = new Error('Upload cancelled');
      err.name = 'AbortError';
      reject(err);
    };

    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener?.('abort', onAbort, { once: true });
    resetTimer();

    Promise.resolve()
      .then(() => fn(resetTimer))
      .then((val) => {
        if (settled) return;
        settled = true;
        clear();
        resolve(val);
      })
      .catch((err) => {
        if (settled) return;
        settled = true;
        clear();
        reject(err);
      });
  });
}

function isRetryableError(err) {
  if (!err) return true;
  if (err.name === 'AbortError') return false;
  if (err.nonRetryable) return false;
  if (err.isTimeout || err.name === 'TimeoutError') return true;
  if (typeof err.status === 'number') {
    if (err.status === 408 || err.status === 429 || err.status >= 500) return true;
    return false; // 400, 401, 403, 413 should not silently retry
  }
  const msg = String(err.message || '');
  if (/unreadable|corrupt|invalid|session key/i.test(msg)) return false;
  return true;
}

function formatPlainStepSentence(step, itemNumber) {
  switch (step) {
    case 'read':
      return `Reading photo ${itemNumber}`;
    case 'preview':
      return `Preparing preview for photo ${itemNumber}`;
    case 'lock':
      return `Locking photo ${itemNumber}`;
    case 'send':
      return `Sending photo ${itemNumber}`;
    case 'retrying':
      return `Retrying photo ${itemNumber}`;
    default:
      return `Working on photo ${itemNumber}`;
  }
}

export function formatFinishLine(doneCount, failedCount = 0, destination = 'personal') {
  if (failedCount > 0 && doneCount === 0) {
    return `${failedCount} ${failedCount === 1 ? 'photo' : 'photos'} did not go through.`;
  }
  const noun = doneCount === 1 ? 'photo is' : 'photos are';
  if (destination === 'phone') {
    return `${doneCount} ${noun} safe on this phone`;
  }
  if (failedCount > 0) {
    return `${doneCount} ${noun} safe in the cloud (${failedCount} failed)`;
  }
  return `${doneCount} ${noun} safe in the cloud`;
}

/**
 * Default browser device state reader (network type + battery level).
 */
export function createDefaultDeviceStateReader() {
  let batteryInfo = { batteryPct: 100, charging: true };
  if (typeof navigator !== 'undefined' && typeof navigator.getBattery === 'function') {
    navigator
      .getBattery()
      .then((bat) => {
        const update = () => {
          batteryInfo = {
            batteryPct: Math.round((bat.level ?? 1) * 100),
            charging: Boolean(bat.charging),
          };
        };
        update();
        bat.addEventListener?.('levelchange', update);
        bat.addEventListener?.('chargingchange', update);
      })
      .catch(() => {});
  }
  return () => {
    const conn = typeof navigator !== 'undefined' ? navigator.connection || navigator.mozConnection || navigator.webkitConnection : null;
    const type = conn?.type || '';
    const onWifi = type ? type === 'wifi' || type === 'ethernet' : true;
    const online = typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
    return {
      online,
      onWifi,
      batteryPct: batteryInfo.batteryPct,
      charging: batteryInfo.charging,
      thermalThrottled: false,
    };
  };
}

/**
 * Fast, resilient, resumable upload manager for Subern.
 * - Single PUT /object for <= 20 MB; 8 MB 3-concurrent resumable multipart for > 20 MB
 * - Parallel original + preview upload
 * - Adaptive concurrency: 4 on Wi-Fi, 2 on mobile data, pauses below 15% battery
 * - 1 MB-sliced Web Worker hashing & VLT3 locking (session key derived ONCE)
 * - 15s small-request timeout, 20s per-step watchdog, backoff retries [1s, 3s, 8s]
 * - Isolates failures so one corrupt/bad photo never stops the rest
 * - Persists queue to IndexedDB for restart resume with idempotent keys (zero duplicates)
 * - Wake lock + foreground service trigger for long runs
 * - Never deletes anything from the phone
 */
export class UploadManager {
  constructor({
    workerUrl = '',
    getAccessToken = async () => null,
    getUserId = async () => null,
    getAccountKey = () => null,
    destination = 'personal',
    familyLaptopId = null,
    familyClient = null,
    queueStorage = null,
    fetchFn = fetch,
    deviceStateFn = createDefaultDeviceStateReader(),
    nativeThumbFn = getNativeThumbnailBlob,
    triggerForegroundServiceFn = triggerNativeBackupNow,
    backoffMs = DEFAULT_BACKOFF_MS,
    stepWatchdogMs = DEFAULT_STEP_WATCHDOG_MS,
    smallTimeoutMs = SMALL_REQUEST_TIMEOUT_MS,
    largePartTimeoutMs = LARGE_PART_TIMEOUT_MS,
    stallNoticeMs = DEFAULT_STALL_NOTICE_MS,
    onStateChange = () => {},
    onItemDone = () => {},
    onAllDone = () => {},
  } = {}) {
    this.workerUrl = String(workerUrl || '').replace(/\/$/, '');
    this.getAccessToken = getAccessToken;
    this.getUserId = getUserId;
    this.getAccountKey = getAccountKey;
    this.destination = destination;
    this.familyLaptopId = familyLaptopId;
    this.familyClient = familyClient;
    this.queueStorage = queueStorage;
    this.fetchFn = fetchFn;
    this.deviceStateFn = deviceStateFn;
    this.nativeThumbFn = nativeThumbFn;
    this.triggerForegroundServiceFn = triggerForegroundServiceFn;
    this.backoffMs = backoffMs;
    this.stepWatchdogMs = stepWatchdogMs;
    this.smallTimeoutMs = smallTimeoutMs;
    this.largePartTimeoutMs = largePartTimeoutMs;
    this.stallNoticeMs = stallNoticeMs;
    this.onStateChange = onStateChange;
    this.onItemDone = onItemDone;
    this.onAllDone = onAllDone;

    this.items = [];
    this.knownHashes = new Set();
    this.running = false;
    this.paused = false;
    this.pausedReason = null;
    this.cancelled = false;
    this.stalled = false;
    this.stallMessage = '';
    this.currentSentence = '';
    this.startedAt = 0;
    this.lastProgressAt = 0;
    this.bytesUploaded = 0;
    this.totalBytes = 0;
    this._abortController = null;
    this._stallTimer = null;
    this._wakeLock = null;
    this._runPromise = null;
  }

  async initFromStorage() {
    if (!this.queueStorage) return [];
    const [savedItems, savedHashes, existingVault] = await Promise.all([
      this.queueStorage.getAllQueueItems?.().catch(() => []) || [],
      this.queueStorage.getAllHashes?.().catch(() => []) || [],
      this.queueStorage.getAllVaultItems?.().catch(() => []) || [],
    ]);
    this.knownHashes = new Set([
      ...savedHashes,
      ...existingVault.map((v) => v.sha256).filter(Boolean),
    ]);
    this.items = [];
    let idx = 1;
    for (const saved of savedItems) {
      if (saved.status === 'done' || saved.status === 'skipped') continue;
      if (saved.sha256 && this.knownHashes.has(saved.sha256)) {
        await this.queueStorage.deleteQueueItem?.(saved.id).catch(() => {});
        continue;
      }
      this.items.push({
        ...saved,
        order: idx++,
        status: 'pending',
        step: 'pending',
        error: null,
      });
    }
    this.totalBytes = this.items.reduce((s, it) => s + Number(it.size || 0), 0);
    this.emit();
    return this.items;
  }

  async enqueueFiles(files, { destination, familyLaptopId } = {}) {
    if (destination) this.destination = destination;
    if (familyLaptopId !== undefined) this.familyLaptopId = familyLaptopId;

    // Load known hashes from storage once
    if (this.queueStorage) {
      const [hashes, vault] = await Promise.all([
        this.queueStorage.getAllHashes?.().catch(() => []) || [],
        this.queueStorage.getAllVaultItems?.().catch(() => []) || [],
      ]);
      for (const h of hashes) this.knownHashes.add(h);
      for (const v of vault) if (v.sha256) this.knownHashes.add(v.sha256);
    }

    // If previous batch completely finished, start a clean batch view
    if (!this.running && this.items.length > 0 && this.items.every((it) => ['done', 'skipped', 'failed', 'cancelled'].includes(it.status))) {
      this.items = [];
      this.bytesUploaded = 0;
      this.totalBytes = 0;
    }

    const baseOrder = this.items.length;
    const added = [];
    for (let i = 0; i < files.length; i += 1) {
      const f = files[i];
      const fileObj = f?.file || f;
      const size = Number(fileObj?.size ?? f?.sizeBytes ?? 0);
      let thumbUrl = null;
      if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && fileObj instanceof Blob) {
        try {
          thumbUrl = URL.createObjectURL(fileObj);
        } catch {
          thumbUrl = null;
        }
      }
      const item = {
        id: f?.id || `up-${Date.now()}-${Math.random().toString(36).slice(2, 7)}-${i}`,
        order: baseOrder + i + 1,
        file: fileObj,
        nativeId: f?.nativeId || null,
        filename: fileObj?.name || f?.filename || `photo-${baseOrder + i + 1}.jpg`,
        size,
        mediaType: fileObj?.type?.startsWith('video/') ? 'video' : 'image',
        thumbUrl,
        status: 'pending',
        step: 'pending',
        attempts: 0,
        error: null,
        sha256: f?.sha256 || null,
        resumeState: f?.resumeState || null,
        createdAt: Date.now() + i,
      };
      this.items.push(item);
      this.totalBytes += size;
      added.push(item);
      await this._persistItem(item);
    }

    this.cancelled = false;
    this.paused = false;
    this.pausedReason = null;
    this.emit();
    return added;
  }

  async _persistItem(item) {
    if (!this.queueStorage?.saveQueueItem) return;
    try {
      await this.queueStorage.saveQueueItem({
        id: item.id,
        file: item.file,
        nativeId: item.nativeId,
        filename: item.filename,
        size: item.size,
        mediaType: item.mediaType,
        status: item.status,
        attempts: item.attempts,
        error: item.error,
        sha256: item.sha256,
        resumeState: item.resumeState,
        createdAt: item.createdAt,
      });
    } catch {
      // ignore persistence errors in restricted storage
    }
  }

  async _acquireWakeLock() {
    try {
      if (typeof navigator !== 'undefined' && navigator.wakeLock?.request && !this._wakeLock) {
        this._wakeLock = await navigator.wakeLock.request('screen');
      }
    } catch {
      this._wakeLock = null;
    }
  }

  async _releaseWakeLock() {
    try {
      if (this._wakeLock) {
        await this._wakeLock.release();
        this._wakeLock = null;
      }
    } catch {
      this._wakeLock = null;
    }
  }

  _startStallMonitor() {
    this._stopStallMonitor();
    this.lastProgressAt = Date.now();
    this.stalled = false;
    this.stallMessage = '';
    const checkMs = Math.min(2000, Math.max(50, Math.floor(this.stallNoticeMs / 4)));
    this._stallTimer = setInterval(() => {
      if (!this.running || this.paused) return;
      if (Date.now() - this.lastProgressAt >= this.stallNoticeMs && !this.stalled) {
        this.stalled = true;
        this.stallMessage = 'Still working, slow connection';
        this.emit();
      }
    }, checkMs);
  }

  _stopStallMonitor() {
    if (this._stallTimer) {
      clearInterval(this._stallTimer);
      this._stallTimer = null;
    }
  }

  _touchProgress(deltaBytes = 0) {
    this.lastProgressAt = Date.now();
    if (deltaBytes > 0) this.bytesUploaded += deltaBytes;
    if (this.stalled) {
      this.stalled = false;
      this.stallMessage = '';
    }
  }

  getSnapshot() {
    const total = this.items.length;
    let done = 0;
    let skipped = 0;
    let failed = 0;
    let active = 0;
    let pending = 0;
    for (const it of this.items) {
      if (it.status === 'done') done += 1;
      else if (it.status === 'skipped') skipped += 1;
      else if (it.status === 'failed') failed += 1;
      else if (it.status === 'pending') pending += 1;
      else if (it.status !== 'cancelled') active += 1;
    }
    const completed = done + skipped;
    const elapsedSec = this.startedAt ? Math.max(0.1, (Date.now() - this.startedAt) / 1000) : 0;
    const speedBps = elapsedSec > 0 ? this.bytesUploaded / elapsedSec : 0;
    const remainingBytes = Math.max(0, this.totalBytes - this.bytesUploaded);
    const etaSeconds = speedBps > 0 ? Math.ceil(remainingBytes / speedBps) : null;

    return {
      running: this.running,
      paused: this.paused,
      pausedReason: this.pausedReason,
      cancelled: this.cancelled,
      stalled: this.stalled,
      stallMessage: this.stallMessage,
      currentSentence: this.currentSentence,
      destination: this.destination,
      stats: { total, done, skipped, completed, failed, active, pending },
      bytesUploaded: this.bytesUploaded,
      totalBytes: this.totalBytes,
      speedBps,
      etaSeconds,
      finishLine: !this.running && total > 0 && pending === 0 ? formatFinishLine(completed, failed, this.destination) : '',
      items: this.items.map((it) => ({
        id: it.id,
        order: it.order,
        filename: it.filename,
        size: it.size,
        thumbUrl: it.thumbUrl,
        status: it.status,
        step: it.step,
        attempts: it.attempts,
        error: it.error,
      })),
    };
  }

  emit() {
    try {
      this.onStateChange(this.getSnapshot());
    } catch {
      // never let UI callback crash upload pipeline
    }
  }

  pause(reason = 'user') {
    if (!this.running) return;
    this.paused = true;
    this.pausedReason = reason;
    this.currentSentence = reason === 'battery_low' ? 'Paused to save battery (below 15%)' : 'Upload paused';
    this._releaseWakeLock();
    this.emit();
  }

  resume() {
    if (!this.paused && this.running) return this._runPromise;
    this.paused = false;
    this.pausedReason = null;
    this.cancelled = false;
    return this.start();
  }

  cancel() {
    this.cancelled = true;
    this.paused = false;
    this.pausedReason = null;
    if (this._abortController) {
      this._abortController.abort();
    }
    for (const it of this.items) {
      if (it.status === 'pending' || it.status === 'active' || it.status === 'retrying') {
        it.status = 'cancelled';
        it.step = 'cancelled';
      }
    }
    this.running = false;
    this.currentSentence = 'Upload cancelled';
    this._stopStallMonitor();
    this._releaseWakeLock();
    this.emit();
  }

  async retryItem(itemId) {
    const item = this.items.find((it) => it.id === itemId);
    if (!item) return;
    item.status = 'pending';
    item.step = 'pending';
    item.error = null;
    item.attempts = 0;
    await this._persistItem(item);
    this.cancelled = false;
    this.paused = false;
    this.emit();
    return this.start();
  }

  async retryAllFailed() {
    let any = false;
    for (const it of this.items) {
      if (it.status === 'failed' || it.status === 'cancelled') {
        it.status = 'pending';
        it.step = 'pending';
        it.error = null;
        it.attempts = 0;
        await this._persistItem(it);
        any = true;
      }
    }
    if (!any) return this.getSnapshot();
    this.cancelled = false;
    this.paused = false;
    this.emit();
    return this.start();
  }

  start() {
    if (this.running && this._runPromise) return this._runPromise;
    if (!this.items.some((it) => it.status === 'pending')) {
      return Promise.resolve(this.getSnapshot());
    }

    this.running = true;
    this.paused = false;
    this.pausedReason = null;
    this.cancelled = false;
    if (!this.startedAt) this.startedAt = Date.now();
    this._abortController = new AbortController();
    this._startStallMonitor();
    this._acquireWakeLock();

    const pendingCount = this.items.filter((it) => it.status === 'pending').length;
    if (pendingCount > LONG_RUN_ITEM_THRESHOLD || this.totalBytes > LONG_RUN_BYTES_THRESHOLD) {
      Promise.resolve(this.triggerForegroundServiceFn?.()).catch(() => {});
    }

    this.emit();
    this._runPromise = this._drainQueue()
      .finally(() => {
        this.running = false;
        this._stopStallMonitor();
        this._releaseWakeLock();
        this.emit();
        if (!this.paused && !this.cancelled) {
          this.onAllDone(this.getSnapshot());
        }
      })
      .then(() => this.getSnapshot());
    return this._runPromise;
  }

  async _drainQueue() {
    const activeSet = new Set();

    while (!this.cancelled && !this.paused) {
      const devState = this.deviceStateFn();
      if (devState.online === false) {
        this.paused = true;
        this.pausedReason = 'offline';
        this.currentSentence = 'Waiting for internet connection';
        this.emit();
        break;
      }
      const { concurrency, pausedReason } = computeAdaptiveConcurrency(devState);
      if (pausedReason || concurrency <= 0) {
        this.paused = true;
        this.pausedReason = pausedReason || 'battery_low';
        this.currentSentence = 'Paused to save battery (below 15%)';
        this.emit();
        break;
      }

      while (activeSet.size < concurrency && !this.cancelled && !this.paused) {
        const next = this.items.find((it) => it.status === 'pending');
        if (!next) break;
        next.status = 'active';
        const p = this._processOneItem(next).finally(() => {
          activeSet.delete(p);
        });
        activeSet.add(p);
      }

      if (activeSet.size === 0) break;
      await Promise.race(activeSet);
    }

    if (activeSet.size > 0) {
      await Promise.allSettled(activeSet);
    }
  }

  async _processOneItem(item) {
    const signal = this._abortController?.signal || null;
    const setStep = (step) => {
      item.step = step;
      this.currentSentence = formatPlainStepSentence(step, item.order);
      this._touchProgress(0);
      this.emit();
    };

    try {
      const accountKey = this.getAccountKey();
      if (!(accountKey instanceof Uint8Array) || accountKey.length !== 32) {
        const err = new Error('Session is locked. Enter your password once.');
        err.nonRetryable = true;
        throw err;
      }

      // 1. Validate file & compute real SHA-256 + VLT3 lock in Web Worker (1 MB slices, zero Argon2)
      setStep('read');
      if (!item.file || typeof item.file.slice !== 'function') {
        const err = new Error('This file is unreadable or corrupt.');
        err.nonRetryable = true;
        throw err;
      }

      const [lockedOriginal, meta, rawPreview] = await Promise.all([
        withStepWatchdog(
          'lock',
          this.stepWatchdogMs,
          async (heartbeat) => {
            setStep('lock');
            const res = await hashAndLockFileOffThread({
              file: item.file,
              accountKey,
              signal,
              onProgress: () => {
                heartbeat();
                this._touchProgress(0);
              },
            });
            perfTracker.record('read', res.readMs || 0);
            perfTracker.record('lock', res.lockMs || 0);
            return res;
          },
          signal
        ),
        extractPhotoMetadata(item.file).catch(() => ({
          filename: item.filename,
          mimeType: item.file.type || 'image/jpeg',
          dateTaken: new Date(item.file.lastModified || Date.now()).toISOString(),
        })),
        withStepWatchdog(
          'preview',
          this.stepWatchdogMs,
          async () => {
            const tPrev = performance.now();
            const thumb = await createPhotoThumbnail(item.file, {
              nativeId: item.nativeId,
              mediaType: item.mediaType,
              nativeThumbFn: this.nativeThumbFn,
            });
            perfTracker.record('preview', performance.now() - tPrev);
            return thumb;
          },
          signal
        ).catch(() => null),
      ]);

      const sha256 = lockedOriginal.sha256;
      item.sha256 = sha256;

      // Deduplicate by real SHA-256 hash
      if (this.knownHashes.has(sha256)) {
        item.status = 'skipped';
        item.step = 'done';
        item.error = null;
        this._touchProgress(item.size);
        await this.queueStorage?.deleteQueueItem?.(item.id).catch(() => {});
        this.emit();
        this.onItemDone(item, this.getSnapshot());
        return;
      }

      // Lock metadata + preview with session accountKey (zero Argon2id!)
      const tMetaLock = performance.now();
      const [encMeta, encPreviewRes] = await Promise.all([
        encryptMetadata({ ...meta, sha256 }, null, { accountKey }),
        rawPreview
          ? encryptImageFile(new File([rawPreview], 'thumb.jpg', { type: 'image/jpeg' }), null, { accountKey })
          : Promise.resolve(null),
      ]);
      perfTracker.record('lock', performance.now() - tMetaLock);
      const encPreviewBlob = encPreviewRes?.encryptedBlob || null;

      // 2. Upload original & preview IN PARALLEL with watchdog + backoff retries [1s, 3s, 8s]
      const userId = await this.getUserId();
      const { originalKey, previewKey } = buildIdempotentObjectKeys(userId, sha256);
      let r2Key = null;
      let r2ThumbKey = null;

      if (this.workerUrl && this.destination !== 'phone') {
        const maxAttempts = this.backoffMs.length + 1;
        let lastErr = null;
        let uploaded = false;

        for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
          if (this.cancelled || signal?.aborted) {
            const ce = new Error('Upload cancelled');
            ce.name = 'AbortError';
            throw ce;
          }
          if (attempt > 1) {
            item.status = 'retrying';
            item.attempts = attempt - 1;
            setStep('retrying');
            await sleep(this.backoffMs[attempt - 2], signal);
            item.status = 'active';
          }

          setStep('send');
          try {
            const accessToken = await this.getAccessToken();
            await withStepWatchdog(
              'send',
              this.stepWatchdogMs,
              async (heartbeat) => {
                const tasks = [
                  uploadLockedBlobToR2({
                    blob: lockedOriginal.encryptedBlob,
                    workerUrl: this.workerUrl,
                    accessToken,
                    objectKey: originalKey,
                    resumeState: item.resumeState,
                    signal,
                    fetchFn: this.fetchFn,
                    smallTimeoutMs: this.smallTimeoutMs,
                    largePartTimeoutMs: this.largePartTimeoutMs,
                    onResumeState: (rs) => {
                      item.resumeState = rs;
                      this._persistItem(item);
                    },
                    onProgress: () => {
                      heartbeat();
                      this._touchProgress(0);
                    },
                  }),
                ];
                if (encPreviewBlob) {
                  tasks.push(
                    uploadLockedBlobToR2({
                      blob: encPreviewBlob,
                      workerUrl: this.workerUrl,
                      accessToken,
                      objectKey: previewKey,
                      signal,
                      fetchFn: this.fetchFn,
                      smallTimeoutMs: this.smallTimeoutMs,
                      largePartTimeoutMs: this.largePartTimeoutMs,
                      onProgress: () => {
                        heartbeat();
                        this._touchProgress(0);
                      },
                    })
                  );
                }
                await Promise.all(tasks);
              },
              signal
            );
            r2Key = originalKey;
            r2ThumbKey = encPreviewBlob ? previewKey : null;
            uploaded = true;
            break;
          } catch (err) {
            lastErr = err;
            item.attempts = attempt;
            if (!isRetryableError(err) || attempt >= maxAttempts) {
              throw err;
            }
          }
        }
        if (!uploaded && lastErr) throw lastErr;
      }

      // 3. Register metadata record with backend (if signed in & cloud destination)
      if (this.familyClient && userId && this.destination !== 'phone') {
        const up = await this.familyClient.upsertVaultItem({
          id: `ph-${sha256.slice(0, 24)}`,
          sha256,
          size_bytes: item.size,
          storage_status: ITEM_STATUSES.VAULT_ONLY,
          destination: this.destination,
          family_laptop_id: this.destination === 'family' ? this.familyLaptopId : null,
          r2_key: r2Key,
          r2_thumb_key: r2ThumbKey,
        });
        if (up?.quotaExceeded) {
          const qe = new Error(up.message || 'Storage quota reached.');
          qe.nonRetryable = true;
          throw qe;
        }
      }

      // 4. Save locally to IndexedDB (NEVER deletes anything from the phone!)
      if (this.queueStorage) {
        await this.queueStorage.saveHash?.(sha256);
        await this.queueStorage.saveVaultItem?.({
          id: `ph-${sha256.slice(0, 24)}`,
          sha256,
          localSizeBytes: item.size,
          hasLocalPhoneCopy: true,
          mediaType: item.mediaType,
          filename: item.filename,
          storageStatus: ITEM_STATUSES.VAULT_ONLY,
          r2Key,
          r2ThumbKey,
          encryptedThumbBlob: encPreviewBlob,
          encryptedMetadataBlob: encMeta,
          displayDateTaken: meta.dateTaken,
          createdAt: Date.now(),
        });
        await this.queueStorage.deleteQueueItem?.(item.id).catch(() => {});
      }

      this.knownHashes.add(sha256);
      item.status = 'done';
      item.step = 'done';
      item.error = null;
      item.file = null; // Free file memory once safely stored
      this._touchProgress(item.size);
      perfTracker.markItemDone();
      this.emit();
      this.onItemDone(item, this.getSnapshot());
    } catch (err) {
      if (err?.name === 'AbortError' || this.cancelled) {
        item.status = 'cancelled';
        item.step = 'cancelled';
        item.error = null;
      } else {
        item.status = 'failed';
        item.step = 'failed';
        item.error = err?.message || 'Upload failed';
        await this._persistItem(item);
      }
      this.emit();
    }
  }
}
