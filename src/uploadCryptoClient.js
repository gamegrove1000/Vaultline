import sodium from 'libsodium-wrappers-sumo';

export const UPLOAD_SLICE_BYTES = 1024 * 1024; // 1 MB slices
const STREAM_V3_HEADER = new TextEncoder().encode('VLT3');
const KDF_CONTEXT_FILE = 'VLT3FILE';

let uploadWorkers = [];
let nextIdx = 0;
let seq = 0;
let cachedAccountKey = null;
const pendingJobs = new Map();

function yieldTick() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function frameChunk(chunkBytes) {
  const framed = new Uint8Array(4 + chunkBytes.length);
  new DataView(framed.buffer).setUint32(0, chunkBytes.length, true);
  framed.set(chunkBytes, 4);
  return framed;
}

function getPoolSize() {
  const cores = typeof navigator !== 'undefined' && navigator.hardwareConcurrency ? navigator.hardwareConcurrency : 2;
  return Math.min(4, Math.max(2, Math.floor(cores / 2) || 2));
}

function ensurePool() {
  if (typeof Worker === 'undefined') return [];
  if (uploadWorkers.length === 0) {
    const count = getPoolSize();
    for (let i = 0; i < count; i += 1) {
      try {
        const w = new Worker(new URL('./uploadCryptoWorker.js', import.meta.url), { type: 'module' });
        w.onmessage = (e) => {
          const msg = e.data || {};
          if (msg.type === 'keyReady') return;
          const job = pendingJobs.get(msg.id);
          if (!job) return;
          if (msg.type === 'progress') {
            job.onProgress?.(msg.bytesDone, msg.totalBytes);
            return;
          }
          pendingJobs.delete(msg.id);
          if (msg.ok) {
            job.resolve({
              sha256: msg.sha256,
              encryptedBlob: new Blob([msg.buffer], { type: 'application/octet-stream' }),
              originalSize: msg.originalSize,
              encryptedSize: msg.encryptedSize,
              readMs: msg.readMs,
              lockMs: msg.lockMs,
            });
          } else {
            job.reject(new Error(msg.error || 'Could not lock file'));
          }
        };
        if (cachedAccountKey) {
          w.postMessage({ type: 'initKey', accountKeyBytes: cachedAccountKey });
        }
        uploadWorkers.push(w);
      } catch {
        break;
      }
    }
  }
  return uploadWorkers;
}

export function initUploadCryptoKey(accountKey) {
  cachedAccountKey = accountKey instanceof Uint8Array ? new Uint8Array(accountKey) : null;
  const pool = ensurePool();
  for (const w of pool) {
    w.postMessage({ type: 'initKey', accountKeyBytes: cachedAccountKey });
  }
}

export function clearUploadCryptoKey() {
  if (cachedAccountKey) {
    cachedAccountKey.fill(0);
    cachedAccountKey = null;
  }
  for (const w of uploadWorkers) {
    w.postMessage({ type: 'clearKey' });
  }
}

/**
 * Fallback 1 MB-sliced hashing & VLT3 locking when Web Workers are unavailable (e.g. Node.js tests).
 * Yields between every 1 MB slice so the event loop never stalls.
 * Uses pre-derived session accountKey ONLY (zero Argon2id per file).
 */
export async function hashAndLockIn1MbSlices({ file, accountKey, onProgress = null, signal = null }) {
  await sodium.ready;
  if (!(accountKey instanceof Uint8Array) || accountKey.length !== 32) {
    throw new Error('Session key is not unlocked.');
  }
  if (!file || typeof file.slice !== 'function') {
    throw new Error('Unreadable or corrupt file.');
  }

  const totalSize = Number(file.size || 0);
  const hashState = sodium.crypto_hash_sha256_init();

  const subkeyIdBytes = sodium.randombytes_buf(8);
  const subkeyId = new DataView(subkeyIdBytes.buffer, subkeyIdBytes.byteOffset, 8).getBigUint64(0, true);
  const fileKey = sodium.crypto_kdf_derive_from_key(
    sodium.crypto_secretstream_xchacha20poly1305_KEYBYTES,
    subkeyId,
    KDF_CONTEXT_FILE,
    accountKey
  );

  const mimeBytes = new TextEncoder().encode(file.type || 'application/octet-stream');
  if (mimeBytes.length > 255) {
    sodium.memzero(fileKey);
    throw new Error('Unsupported file type.');
  }

  let readMs = 0;
  let lockMs = 0;
  const parts = [];
  let encryptedSize = 0;

  try {
    const tInit = performance.now();
    const init = sodium.crypto_secretstream_xchacha20poly1305_init_push(fileKey);
    const fileHeader = new Uint8Array(STREAM_V3_HEADER.length + subkeyIdBytes.length + init.header.length);
    fileHeader.set(STREAM_V3_HEADER, 0);
    fileHeader.set(subkeyIdBytes, STREAM_V3_HEADER.length);
    fileHeader.set(init.header, STREAM_V3_HEADER.length + subkeyIdBytes.length);
    parts.push(fileHeader);
    encryptedSize += fileHeader.length;

    const mimePlain = new Uint8Array(1 + mimeBytes.length);
    mimePlain[0] = mimeBytes.length;
    mimePlain.set(mimeBytes, 1);
    const mimeCipher = sodium.crypto_secretstream_xchacha20poly1305_push(
      init.state,
      mimePlain,
      null,
      totalSize === 0
        ? sodium.crypto_secretstream_xchacha20poly1305_TAG_FINAL
        : sodium.crypto_secretstream_xchacha20poly1305_TAG_MESSAGE
    );
    sodium.memzero(mimePlain);
    const framedMime = frameChunk(mimeCipher);
    parts.push(framedMime);
    encryptedSize += framedMime.length;
    lockMs += performance.now() - tInit;

    for (let offset = 0; offset < totalSize; offset += UPLOAD_SLICE_BYTES) {
      if (signal?.aborted) {
        const err = new Error('Upload cancelled');
        err.name = 'AbortError';
        throw err;
      }
      const end = Math.min(offset + UPLOAD_SLICE_BYTES, totalSize);
      const isLast = end >= totalSize;

      const tRead = performance.now();
      const sliceBuf = await file.slice(offset, end).arrayBuffer();
      const sliceBytes = new Uint8Array(sliceBuf);
      readMs += performance.now() - tRead;

      const tLock = performance.now();
      sodium.crypto_hash_sha256_update(hashState, sliceBytes);
      const tag = isLast
        ? sodium.crypto_secretstream_xchacha20poly1305_TAG_FINAL
        : sodium.crypto_secretstream_xchacha20poly1305_TAG_MESSAGE;
      const cipherChunk = sodium.crypto_secretstream_xchacha20poly1305_push(
        init.state,
        sliceBytes,
        null,
        tag
      );
      sodium.memzero(sliceBytes);
      const framed = frameChunk(cipherChunk);
      parts.push(framed);
      encryptedSize += framed.length;
      lockMs += performance.now() - tLock;

      onProgress?.(end, totalSize);
      await yieldTick();
    }

    const digest = sodium.crypto_hash_sha256_final(hashState);
    const sha256 = sodium.to_hex(digest);
    return {
      sha256,
      encryptedBlob: new Blob(parts, { type: 'application/octet-stream' }),
      originalSize: totalSize,
      encryptedSize,
      readMs,
      lockMs,
    };
  } finally {
    sodium.memzero(fileKey);
  }
}

/**
 * Offloads reading, SHA-256 hashing, and VLT3 locking to the Web Worker pool in 1 MB slices.
 */
export async function hashAndLockFileOffThread({ file, accountKey = null, onProgress = null, signal = null }) {
  const key = accountKey || cachedAccountKey;
  const pool = ensurePool();
  if (!pool.length) {
    return hashAndLockIn1MbSlices({ file, accountKey: key, onProgress, signal });
  }
  const worker = pool[nextIdx % pool.length];
  nextIdx = (nextIdx + 1) % pool.length;
  const id = ++seq;
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      pendingJobs.delete(id);
      const err = new Error('Upload cancelled');
      err.name = 'AbortError';
      reject(err);
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener?.('abort', onAbort, { once: true });
    pendingJobs.set(id, {
      onProgress,
      resolve: (val) => {
        signal?.removeEventListener?.('abort', onAbort);
        resolve(val);
      },
      reject: (err) => {
        signal?.removeEventListener?.('abort', onAbort);
        reject(err);
      },
    });
    worker.postMessage({
      type: 'hashAndLock',
      id,
      file,
      accountKeyBytes: cachedAccountKey ? null : key,
    });
  });
}
