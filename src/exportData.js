/**
 * Safe "Export my data" & "Verify my backup" engine (Part 4).
 * - Never deletes or modifies source files
 * - Writes into YYYY/MM folders with original filenames and dates
 * - Checks free disk space first, supports pause/resume, skips already-exported files
 * - Verifies exported size and hash
 */
export const EXPORT_SAFETY_NOTE = 'Exported photos are not locked. Keep them somewhere safe.';

export function formatExportPath(item) {
  const d = new Date(item.dateTaken || item.displayDateTaken || item.createdAt || Date.now());
  const yyyy = Number.isNaN(d.getTime()) ? 'Unknown' : String(d.getFullYear());
  const mm = Number.isNaN(d.getTime()) ? '00' : String(d.getMonth() + 1).padStart(2, '0');
  const safeName = String(item.filename || `${item.id}.jpg`).replace(/[\\/:*?"<>|]/g, '_');
  return `${yyyy}/${mm}/${safeName}`;
}

export function estimateExportSeconds(totalBytes, bytesPerSec = 40 * 1024 * 1024) {
  if (!totalBytes || totalBytes <= 0) return 1;
  return Math.max(1, Math.ceil(totalBytes / bytesPerSec));
}

export async function exportDecryptedLibrary({
  items = [],
  unlocked = false,
  freeDiskBytes = Infinity,
  alreadyExportedPaths = new Set(),
  decryptFn,
  writeFileFn,
  hashBytesFn,
  shouldPauseFn = () => false,
  onProgress = () => {},
} = {}) {
  if (!unlocked) {
    throw new Error('Enter your password or Keys before exporting.');
  }
  const neededBytes = items.reduce((s, i) => s + Number(i.localSizeBytes || i.sizeBytes || 0), 0);
  if (neededBytes > freeDiskBytes) {
    throw new Error('Not enough free space in the chosen folder to export everything.');
  }

  let exportedCount = 0;
  let skippedCount = 0;
  const problems = [];
  let paused = false;

  for (let i = 0; i < items.length; i += 1) {
    if (shouldPauseFn()) {
      paused = true;
      break;
    }
    const item = items[i];
    const relPath = formatExportPath(item);
    if (alreadyExportedPaths.has(relPath)) {
      skippedCount += 1;
      continue;
    }

    try {
      const plainBytes = await decryptFn(item);
      const expectedHash = hashBytesFn ? await hashBytesFn(plainBytes) : null;
      const written = await writeFileFn({
        relativePath: relPath,
        bytes: plainBytes,
        originalDateMs: new Date(item.dateTaken || item.displayDateTaken || item.createdAt || Date.now()).getTime(),
      });
      if (written?.size !== undefined && written.size !== plainBytes.length) {
        throw new Error('Exported file size mismatch');
      }
      if (expectedHash && written?.hash && written.hash !== expectedHash) {
        throw new Error('Exported file hash mismatch');
      }
      alreadyExportedPaths.add(relPath);
      exportedCount += 1;
      onProgress({ exportedCount, skippedCount, total: items.length, currentPath: relPath });
    } catch (err) {
      problems.push({ id: item.id, error: err?.message || 'Export error' });
    }
  }

  return {
    exportedCount,
    skippedCount,
    problems,
    paused,
    note: EXPORT_SAFETY_NOTE,
    summaryText: `${exportedCount.toLocaleString()} exported, ${problems.length} problems`,
  };
}

/**
 * Verifies a random sample of stored files can be unlocked and read cleanly.
 */
export async function verifyBackupSample({ items = [], sampleSize = 5, decryptFn } = {}) {
  if (!items.length) return { checked: 0, passed: 0, failed: 0, ok: true };
  const shuffled = [...items].sort(() => Math.random() - 0.5);
  const sample = shuffled.slice(0, Math.min(sampleSize, items.length));
  let passed = 0;
  let failed = 0;
  for (const item of sample) {
    try {
      const bytes = await decryptFn(item);
      if (bytes && bytes.length > 0) passed += 1;
      else failed += 1;
    } catch {
      failed += 1;
    }
  }
  return { checked: sample.length, passed, failed, ok: failed === 0 };
}
