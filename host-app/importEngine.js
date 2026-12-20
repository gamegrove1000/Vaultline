const fs = require('node:fs');
const path = require('node:path');
const { getYearMonthSubdir, hashDiskFileSha256 } = require('./syncEngine.js');

const MEDIA_EXT_RE = /\.(jpe?g|png|webp|heic|gif|mp4|mov|m4v|mkv|webm)$/i;
const CHUNK_SIZE = 4 * 1024 * 1024;

async function getSodium() {
  const mod = await import('libsodium-wrappers-sumo');
  const sodium = mod.default;
  await sodium.ready;
  return sodium;
}

/**
 * Stream media file paths one by one without holding 100,000 paths in memory.
 */
async function* iterMediaFiles(dir) {
  const dirHandle = await fs.promises.opendir(dir);
  for await (const entry of dirHandle) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      yield* iterMediaFiles(fullPath);
    } else if (entry.isFile() && MEDIA_EXT_RE.test(entry.name)) {
      yield fullPath;
    }
  }
}

/**
 * Encrypt a local file in 4 MB chunks directly to `destPath` using libsodium secretstream.
 */
async function encryptFileToDisk(srcPath, destPath, key) {
  const sodium = await getSodium();
  const stat = fs.statSync(srcPath);
  const { state, header } = sodium.crypto_secretstream_xchacha20poly1305_init_push(key);

  const out = fs.createWriteStream(destPath);
  const magic = Buffer.from('VLT2');
  const salt = Buffer.from(sodium.randombytes_buf(16));
  out.write(Buffer.concat([magic, salt, Buffer.from(header)]));

  const readStream = fs.createReadStream(srcPath, { highWaterMark: CHUNK_SIZE });
  let bytesRead = 0;

  for await (const chunk of readStream) {
    bytesRead += chunk.length;
    const isLast = bytesRead >= stat.size;
    const tag = isLast
      ? sodium.crypto_secretstream_xchacha20poly1305_TAG_FINAL
      : sodium.crypto_secretstream_xchacha20poly1305_TAG_MESSAGE;
    const cipher = sodium.crypto_secretstream_xchacha20poly1305_push(
      state,
      new Uint8Array(chunk),
      null,
      tag
    );
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32LE(cipher.length, 0);
    out.write(lenBuf);
    out.write(Buffer.from(cipher));
  }

  await new Promise((resolve, reject) => {
    out.end(resolve);
    out.on('error', reject);
  });
}

/**
 * Import photos and videos from a local folder on the Host:
 * - Streams files one by one (handles 100,000+ files without freezing)
 * - Skips duplicates by SHA-256
 * - Encrypts originals locally to Host library (`YYYY/MM/`)
 * - Uploads ONLY encrypted previews + index to the vault (never re-uploads originals)
 */
async function importFromFolder({
  sourceFolder,
  storageFolder,
  masterKey,
  knownHashes = new Set(),
  uploadPreviewAndIndex,
  onProgress = () => {},
}) {
  let processed = 0;
  let imported = 0;
  let skipped = 0;

  for await (const filePath of iterMediaFiles(sourceFolder)) {
    processed++;
    const sha256 = await hashDiskFileSha256(filePath);

    if (knownHashes.has(sha256)) {
      skipped++;
      onProgress({ processed, imported, skipped, currentFile: path.basename(filePath) });
      continue;
    }

    const stat = fs.statSync(filePath);
    const dateTaken = stat.mtime.toISOString();
    const { year, month } = getYearMonthSubdir(dateTaken);
    const targetDir = path.join(storageFolder, year, month);
    fs.mkdirSync(targetDir, { recursive: true });

    const filename = path.basename(filePath);
    const destPath = path.join(targetDir, `${sha256.slice(0, 12)}_${filename}.vlt2`);

    await encryptFileToDisk(filePath, destPath, masterKey);
    knownHashes.add(sha256);

    const isVideo = /\.(mp4|mov|m4v|mkv|webm)$/i.test(filename);
    await uploadPreviewAndIndex({
      id: `host-${sha256.slice(0, 16)}`,
      sha256,
      filename,
      dateTaken,
      sizeBytes: stat.size,
      isVideo,
      storageStatus: 'host only',
      // Explicitly NO originalBytes uploaded
    });

    imported++;
    onProgress({ processed, imported, skipped, currentFile: filename });

    // Yield to event loop so UI stays responsive on 100,000+ files
    await new Promise((r) => setImmediate(r));
  }

  return { processed, imported, skipped };
}

module.exports = {
  iterMediaFiles,
  importFromFolder,
};
