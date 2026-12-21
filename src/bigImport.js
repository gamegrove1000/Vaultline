import { runFastUploadPipeline } from './fastUploadPipeline.js';

export const DEFAULT_CLOUD_LIMIT_BYTES = 5 * 1024 * 1024 * 1024; // 5 GB waiting safety limit
const CHECKPOINT_KEY = 'vaultline_big_import_checkpoint_v1';

export function formatDurationPlain(seconds) {
  if (!seconds || seconds <= 60) return 'under 1 minute';
  const mins = Math.round(seconds / 60);
  if (mins < 60) return `about ${mins} minutes`;
  const hrs = (mins / 60).toFixed(1);
  return `about ${hrs} hours`;
}

/**
 * Produces an honest time estimate and plain-English recommendation for a huge library (200 GB+).
 */
export function buildBigImportPlan({
  photoCount = 0,
  videoCount = 0,
  totalBytes = 0,
  measuredInternetBytesPerSec = 3 * 1024 * 1024, // ~24 Mbps default if not yet measured
  lanBytesPerSec = 35 * 1024 * 1024,
  usbBytesPerSec = 120 * 1024 * 1024,
} = {}) {
  const totalItems = photoCount + videoCount;
  const isHuge = totalBytes >= DEFAULT_CLOUD_LIMIT_BYTES;
  return {
    photoCount,
    videoCount,
    totalItems,
    totalBytes,
    advice: isHuge
      ? 'This is a lot. The fastest way is to connect your phone to your laptop.'
      : 'Your library is ready to back up.',
    options: {
      usb: {
        label: 'Use a USB cable',
        estimate: formatDurationPlain(totalBytes / usbBytesPerSec),
        description: 'Copy your phone photo folders to your laptop, then run Import from folder on the laptop app.',
      },
      wifi: {
        label: 'Use the same Wi-Fi',
        estimate: formatDurationPlain(totalBytes / lanBytesPerSec),
        description: 'Send directly from your phone to your laptop over home Wi-Fi, skipping the cloud.',
      },
      internet: {
        label: 'Upload over the internet',
        estimate: formatDurationPlain(totalBytes / measuredInternetBytesPerSec),
        description: 'Moves in safe 5 GB batches so the cloud never overflows while your laptop collects them.',
      },
    },
  };
}

/**
 * Resumable big-library controller (survives app restart, enforces 5 GB cloud waiting limit,
 * keeps UI responsive for 100,000+ files).
 */
export class BigImportController {
  constructor({
    mode = 'internet',
    cloudLimitBytes = DEFAULT_CLOUD_LIMIT_BYTES,
    storage = typeof localStorage !== 'undefined' ? localStorage : null,
  } = {}) {
    this.mode = mode;
    this.cloudLimitBytes = cloudLimitBytes;
    this.storage = storage;
  }

  saveCheckpoint(cp) {
    try {
      this.storage?.setItem(CHECKPOINT_KEY, JSON.stringify(cp));
    } catch {
      // ignore
    }
  }

  loadCheckpoint() {
    try {
      const raw = this.storage?.getItem(CHECKPOINT_KEY);
      return raw ? JSON.parse(raw) : { completedHashes: [], completedCount: 0, mode: this.mode };
    } catch {
      return { completedHashes: [], completedCount: 0, mode: this.mode };
    }
  }

  clearCheckpoint() {
    try {
      this.storage?.removeItem(CHECKPOINT_KEY);
    } catch {
      // ignore
    }
  }

  async run({
    items = [],
    accountKey,
    hashFn,
    previewFn,
    uploadFn,
    deviceStateFn,
    cloudWaitingBytes = 0,
    onProgress = () => {},
  }) {
    const cp = this.loadCheckpoint();
    const knownHashes = new Set(cp.completedHashes || []);
    const knownFingerprints = new Set();

    const effectiveCloudLimit = this.mode === 'internet' ? this.cloudLimitBytes : Infinity;
    const res = await runFastUploadPipeline({
      items,
      accountKey,
      knownFingerprints,
      knownHashes,
      hashFn,
      previewFn,
      uploadFn,
      deviceStateFn,
      cloudWaitingBytes,
      cloudLimitBytes: effectiveCloudLimit,
      onProgress: (p) => {
        this.saveCheckpoint({
          mode: this.mode,
          completedCount: knownHashes.size,
          completedHashes: [...knownHashes],
          updatedAt: Date.now(),
        });
        onProgress(p);
      },
    });

    if (res.pausedReason === 'cloud_limit_reached') {
      res.userMessage = 'The cloud is full of waiting photos. Turn on your laptop so they can move over';
    } else if (res.pausedReason === 'battery_low') {
      res.userMessage = 'Import paused because battery is at or below 15%. Plug in to continue.';
    } else {
      res.userMessage = `Import complete: ${res.uploaded} moved, ${res.skippedByHash + res.skippedByFingerprint} already safe.`;
    }

    this.saveCheckpoint({
      mode: this.mode,
      completedCount: knownHashes.size,
      completedHashes: [...knownHashes],
      pausedReason: res.pausedReason,
      updatedAt: Date.now(),
    });
    return res;
  }
}
