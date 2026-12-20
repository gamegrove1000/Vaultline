const fs = require('node:fs');
const path = require('node:path');
const { hashDiskFileSha256 } = require('./syncEngine.js');

async function getSodium() {
  const mod = await import('libsodium-wrappers-sumo');
  const sodium = mod.default;
  await sodium.ready;
  return sodium;
}

/**
 * Decrypt a VLT2 file on disk using `masterKey` and write the plaintext file to `destPath`.
 */
async function decryptV2FileToDisk(srcPath, destPath, masterKey) {
  const sodium = await getSodium();
  const raw = fs.readFileSync(srcPath);
  if (raw.subarray(0, 4).toString('utf8') !== 'VLT2') {
    throw new Error(`Unsupported format in ${path.basename(srcPath)}`);
  }
  const streamHeader = raw.subarray(20, 44); // 4B magic + 16B salt + 24B header
  const state = sodium.crypto_secretstream_xchacha20poly1305_init_pull(streamHeader, masterKey);

  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const out = fs.createWriteStream(destPath);
  let offset = 44;

  while (offset < raw.length) {
    const chunkLen = raw.readUInt32LE(offset);
    offset += 4;
    const cipherChunk = raw.subarray(offset, offset + chunkLen);
    offset += chunkLen;
    const { message, tag } = sodium.crypto_secretstream_xchacha20poly1305_pull(
      state,
      new Uint8Array(cipherChunk),
      null
    );
    out.write(Buffer.from(message));
    if (tag === sodium.crypto_secretstream_xchacha20poly1305_TAG_FINAL) break;
  }

  await new Promise((resolve, reject) => {
    out.end(resolve);
    out.on('error', reject);
  });
}

/**
 * "Export my data":
 * Decrypts the entire Host library into normal, readable YYYY/MM/ folders
 * with original capture dates restored, usable without Vaultline.
 */
async function exportLibraryToPlainFolders({
  records,
  hostFolder,
  outputFolder,
  masterKey,
}) {
  const exported = [];
  for (const rec of records) {
    const srcPath = path.join(hostFolder, rec.relativePath);
    if (!fs.existsSync(srcPath)) continue;

    const d = rec.dateTaken ? new Date(rec.dateTaken) : new Date();
    const year = Number.isNaN(d.getTime()) ? 'unknown' : String(d.getFullYear());
    const month = Number.isNaN(d.getTime()) ? 'unknown' : String(d.getMonth() + 1).padStart(2, '0');

    const destPath = path.join(outputFolder, year, month, rec.filename);
    await decryptV2FileToDisk(srcPath, destPath, masterKey);
    if (rec.dateTaken && !Number.isNaN(d.getTime())) {
      fs.utimesSync(destPath, d, d);
    }
    exported.push(destPath);
  }
  return exported;
}

/**
 * "Verify backup":
 * Verifies every expected record exists on Host disk and matches its SHA-256 hash.
 */
async function verifyHostBackup({ records, hostFolder }) {
  const valid = [];
  const missing = [];
  const corrupted = [];

  for (const rec of records) {
    const fullPath = path.join(hostFolder, rec.relativePath);
    if (!fs.existsSync(fullPath)) {
      missing.push(rec.id);
      continue;
    }
    const diskHash = await hashDiskFileSha256(fullPath);
    if (diskHash !== rec.encryptedSha256) {
      corrupted.push(rec.id);
    } else {
      valid.push(rec.id);
    }
  }

  return {
    ok: missing.length === 0 && corrupted.length === 0,
    validCount: valid.length,
    missing,
    corrupted,
  };
}

module.exports = {
  exportLibraryToPlainFolders,
  verifyHostBackup,
};
