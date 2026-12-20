const fs = require('node:fs');
const path = require('node:path');
const { hashDiskFileSha256 } = require('./syncEngine.js');

const MANUAL_DELETE_PAUSE_THRESHOLD = 20;

/**
 * Only allow "Remove from this laptop only" if at least 1 other verified copy exists.
 */
function canRemoveFromLaptop(item) {
  return Boolean(item?.otherVerifiedCopies >= 1 || item?.inVault);
}

/**
 * Handle files deleted manually in File Explorer / Finder:
 * Never silently delete elsewhere. Mark "Missing on this laptop",
 * and pause all syncing if > 20 files disappear at once.
 */
function handleManualDeletions(missingItems) {
  const marked = (missingItems || []).map((item) => ({
    ...item,
    status: 'Missing on this laptop',
  }));
  const pauseSync = marked.length > MANUAL_DELETE_PAUSE_THRESHOLD;
  return { marked, pauseSync };
}

/**
 * Storage budget & 10% free-space guard.
 */
function checkStorageBudget({ usedBytes, capBytes, freeDiskBytes, totalDiskBytes }) {
  const freeRatio = totalDiskBytes > 0 ? freeDiskBytes / totalDiskBytes : 1;
  const lowDisk = freeRatio < 0.1;
  const overCap = capBytes > 0 && usedBytes >= capBytes;
  return {
    pauseNewDownloads: lowDisk || overCap,
    lowDiskWarning: lowDisk,
    overCapWarning: overCap,
  };
}

/**
 * Move library to a new folder/drive: copy -> verify every SHA-256 hash -> switch.
 */
async function moveLibraryVerified({ items, srcDir, destDir }) {
  const copied = [];
  for (const item of items) {
    const src = path.join(srcDir, item.relativePath);
    const dest = path.join(destDir, item.relativePath);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
    const srcHash = await hashDiskFileSha256(src);
    const destHash = await hashDiskFileSha256(dest);
    if (srcHash !== destHash) {
      fs.unlinkSync(dest);
      throw new Error(`Hash mismatch while moving ${item.relativePath}`);
    }
    copied.push(dest);
  }
  return { movedCount: copied.length, newDir: destDir };
}

/**
 * Weekly integrity check: re-hash random stored files and report any damage.
 */
async function runWeeklyIntegrityCheck({ items, hostFolder, sampleSize = 10 }) {
  const sample = [...(items || [])].sort(() => Math.random() - 0.5).slice(0, sampleSize);
  const damaged = [];
  for (const item of sample) {
    const fullPath = path.join(hostFolder, item.relativePath);
    if (!fs.existsSync(fullPath)) {
      damaged.push({ id: item.id, reason: 'Missing file' });
      continue;
    }
    const diskHash = await hashDiskFileSha256(fullPath);
    if (diskHash !== item.expectedSha256) {
      damaged.push({ id: item.id, reason: 'Hash mismatch' });
    }
  }
  return { checked: sample.length, damaged, ok: damaged.length === 0 };
}

module.exports = {
  MANUAL_DELETE_PAUSE_THRESHOLD,
  canRemoveFromLaptop,
  handleManualDeletions,
  checkStorageBudget,
  moveLibraryVerified,
  runWeeklyIntegrityCheck,
};
