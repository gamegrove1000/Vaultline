const fs = require('node:fs');
const path = require('node:path');

function getYearMonthSubdir(dateTaken) {
  if (!dateTaken) return { year: 'unknown', month: 'unknown' };
  const d = new Date(dateTaken);
  if (Number.isNaN(d.getTime())) return { year: 'unknown', month: 'unknown' };
  return {
    year: String(d.getFullYear()),
    month: String(d.getMonth() + 1).padStart(2, '0'),
  };
}

function sanitizeFilename(name) {
  return String(name || 'item').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
}

async function getSodium() {
  const mod = await import('libsodium-wrappers-sumo');
  const sodium = mod.default;
  await sodium.ready;
  return sodium;
}

/**
 * Compute SHA-256 hex digest of a file on disk in 4 MB chunks using libsodium.
 */
async function hashDiskFileSha256(filePath) {
  const sodium = await getSodium();
  const state = sodium.crypto_hash_sha256_init();
  const stream = fs.createReadStream(filePath, { highWaterMark: 4 * 1024 * 1024 });

  for await (const chunk of stream) {
    sodium.crypto_hash_sha256_update(state, new Uint8Array(chunk));
  }

  return sodium.to_hex(sodium.crypto_hash_sha256_final(state));
}

async function signConfirmation({ item, hostDeviceId, signPrivateKey }) {
  const sodium = await getSodium();
  const payload = JSON.stringify({
    action: 'confirmed',
    itemId: item.id,
    encryptedSha256: item.encryptedSha256,
    hostDeviceId,
    timestamp: new Date().toISOString(),
  });
  const sig = sodium.crypto_sign_detached(
    new TextEncoder().encode(payload),
    signPrivateKey
  );
  return {
    payload,
    signature: sodium.to_base64(sig),
  };
}

/**
 * Sync missing vault originals to `storageFolder/YYYY/MM/`:
 * 1. Download encrypted file to `.part`
 * 2. Check SHA-256 matches `item.encryptedSha256`
 * 3. Move to `YYYY/MM/` and re-verify SHA-256 on disk
 * 4. Send signed "confirmed" message to vault
 * 5. On hash mismatch, retry up to `maxRetries` and log error; never confirm unverified files
 */
async function syncVaultItems({
  items,
  storageFolder,
  hostDeviceId,
  signPrivateKey,
  downloadEncryptedFile,
  confirmWithVault,
  maxRetries = 3,
  onProgress = () => {},
}) {
  if (!storageFolder) {
    throw new Error('Storage folder is not configured.');
  }

  const results = [];
  const errors = [];

  for (const item of items) {
    const { year, month } = getYearMonthSubdir(item.dateTaken);
    const targetDir = path.join(storageFolder, year, month);
    const safeName = sanitizeFilename(item.filename);
    const targetPath = path.join(targetDir, `${item.id}_${safeName}.vlt2`);

    // Skip if already stored and verified on disk
    if (fs.existsSync(targetPath)) {
      const existingHash = await hashDiskFileSha256(targetPath);
      if (existingHash === item.encryptedSha256) {
        results.push({ id: item.id, path: targetPath, status: 'Confirmed (Verified on disk)' });
        continue;
      }
    }

    fs.mkdirSync(targetDir, { recursive: true });
    const partPath = `${targetPath}.part`;

    let synced = false;
    let lastError = null;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        onProgress({ id: item.id, status: attempt > 1 ? `Retrying (${attempt}/${maxRetries})` : 'Downloading' });
        const bytes = await downloadEncryptedFile(item);
        fs.writeFileSync(partPath, Buffer.from(bytes));

        const downloadedHash = await hashDiskFileSha256(partPath);
        if (downloadedHash !== item.encryptedSha256) {
          throw new Error(
            `SHA-256 mismatch for ${item.filename}: expected ${item.encryptedSha256}, got ${downloadedHash}`
          );
        }

        fs.renameSync(partPath, targetPath);

        // Re-verify directly on disk before ever marking confirmed
        const diskHash = await hashDiskFileSha256(targetPath);
        if (diskHash !== item.encryptedSha256) {
          throw new Error(`Disk verification failed for ${item.filename}`);
        }

        const signedMsg = await signConfirmation({ item, hostDeviceId, signPrivateKey });
        await confirmWithVault(signedMsg);

        results.push({ id: item.id, path: targetPath, status: 'Confirmed (Verified on disk)' });
        synced = true;
        break;
      } catch (err) {
        lastError = err;
        if (fs.existsSync(partPath)) {
          fs.unlinkSync(partPath);
        }
        errors.push({
          itemId: item.id,
          filename: item.filename,
          attempt,
          message: err.message,
          timestamp: new Date().toISOString(),
        });
      }
    }

    if (!synced) {
      results.push({
        id: item.id,
        path: null,
        status: `Failed: ${lastError?.message || 'Verification error'}`,
      });
    }
  }

  return { results, errors };
}

module.exports = {
  getYearMonthSubdir,
  hashDiskFileSha256,
  syncVaultItems,
};
