import sodium from 'libsodium-wrappers-sumo';

const SLICE_BYTES = 1024 * 1024; // 1 MB slices that yield to keep UI responsive
const STREAM_V3_HEADER = new TextEncoder().encode('VLT3');
const KDF_CONTEXT_FILE = 'VLT3FILE';

let workerAccountKey = null;

function yieldTick() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function frameChunk(chunkBytes) {
  const framed = new Uint8Array(4 + chunkBytes.length);
  new DataView(framed.buffer).setUint32(0, chunkBytes.length, true);
  framed.set(chunkBytes, 4);
  return framed;
}

function wipeKey(k) {
  if (!k) return;
  try {
    sodium.memzero(k);
  } catch {
    k.fill(0);
  }
}

async function hashAndLockInSlices(file, accountKey, jobId) {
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
    wipeKey(fileKey);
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

    for (let offset = 0; offset < totalSize; offset += SLICE_BYTES) {
      const end = Math.min(offset + SLICE_BYTES, totalSize);
      const isLast = end >= totalSize;

      const tRead = performance.now();
      const buf = await file.slice(offset, end).arrayBuffer();
      const sliceBytes = new Uint8Array(buf);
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

      self.postMessage({ type: 'progress', id: jobId, bytesDone: end, totalBytes: totalSize });
      await yieldTick();
    }

    const digest = sodium.crypto_hash_sha256_final(hashState);
    const sha256 = sodium.to_hex(digest);

    // Combine into a single transferable ArrayBuffer so zero copy back to main thread
    const out = new Uint8Array(encryptedSize);
    let pos = 0;
    for (const p of parts) {
      out.set(p, pos);
      pos += p.length;
    }

    return {
      sha256,
      buffer: out.buffer,
      originalSize: totalSize,
      encryptedSize,
      readMs,
      lockMs,
    };
  } finally {
    wipeKey(fileKey);
  }
}

self.onmessage = async (event) => {
  const msg = event.data || {};
  if (msg.type === 'initKey') {
    wipeKey(workerAccountKey);
    workerAccountKey = msg.accountKeyBytes ? new Uint8Array(msg.accountKeyBytes) : null;
    self.postMessage({ type: 'keyReady', ok: true });
    return;
  }
  if (msg.type === 'clearKey') {
    wipeKey(workerAccountKey);
    workerAccountKey = null;
    return;
  }
  if (msg.type === 'hashAndLock') {
    const { id, file, accountKeyBytes } = msg;
    try {
      const key = workerAccountKey || (accountKeyBytes ? new Uint8Array(accountKeyBytes) : null);
      const res = await hashAndLockInSlices(file, key, id);
      self.postMessage(
        {
          type: 'done',
          id,
          ok: true,
          sha256: res.sha256,
          buffer: res.buffer,
          originalSize: res.originalSize,
          encryptedSize: res.encryptedSize,
          readMs: res.readMs,
          lockMs: res.lockMs,
        },
        [res.buffer]
      );
    } catch (err) {
      self.postMessage({
        type: 'done',
        id,
        ok: false,
        error: err?.message || 'Could not lock file',
      });
    }
  }
};
