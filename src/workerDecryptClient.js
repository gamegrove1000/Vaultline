import { decryptImageBlob } from './crypto.js';

let workerPool = [];
let nextWorkerIdx = 0;
let msgSeq = 0;
const pending = new Map();
let cachedAccountKey = null;
const mainThreadLegacyKeyCache = new Map();

export function getRecommendedWorkerPoolSize() {
  const cores = typeof navigator !== 'undefined' && navigator.hardwareConcurrency ? navigator.hardwareConcurrency : 2;
  return Math.min(4, Math.max(2, Math.floor(cores / 2) || 2));
}

function ensureWorkerPool() {
  if (typeof Worker === 'undefined') return [];
  if (workerPool.length === 0) {
    const size = getRecommendedWorkerPoolSize();
    for (let i = 0; i < size; i += 1) {
      const w = new Worker(new URL('./decryptWorker.js', import.meta.url), { type: 'module' });
      w.onmessage = (e) => {
        const { id, ok, buffer, mimeType, error, type } = e.data || {};
        if (type === 'keyReady') return;
        const entry = pending.get(id);
        if (!entry) return;
        pending.delete(id);
        if (ok) {
          entry.resolve(new Blob([buffer], { type: mimeType }));
        } else {
          entry.reject(new Error(error));
        }
      };
      if (cachedAccountKey) {
        w.postMessage({ type: 'initKey', accountKeyBytes: cachedAccountKey });
      }
      workerPool.push(w);
    }
  }
  return workerPool;
}

/**
 * Send the precomputed 32-byte accountKey ONCE to each worker in the pool.
 */
export function initWorkerPoolKey(accountKey) {
  cachedAccountKey = accountKey instanceof Uint8Array ? new Uint8Array(accountKey) : null;
  const pool = ensureWorkerPool();
  for (const w of pool) {
    w.postMessage({ type: 'initKey', accountKeyBytes: cachedAccountKey });
  }
}

/**
 * Wipe keys in all workers on app lock.
 */
export function clearWorkerPoolKeys() {
  if (cachedAccountKey) {
    cachedAccountKey.fill(0);
    cachedAccountKey = null;
  }
  for (const w of workerPool) {
    w.postMessage({ type: 'clearKey' });
  }
  mainThreadLegacyKeyCache.clear();
}

/**
 * Decrypt an encrypted blob off the main UI thread via the 2–4 worker pool.
 * Uses the precomputed accountKey (zero Argon2id per item).
 */
export async function decryptBlobOffThread(encryptedBlob, keyOrPassword = null) {
  const pool = ensureWorkerPool();
  if (!pool.length) {
    const cred = cachedAccountKey
      ? { accountKey: cachedAccountKey, password: typeof keyOrPassword === 'string' ? keyOrPassword : keyOrPassword?.password }
      : keyOrPassword;
    return decryptImageBlob(encryptedBlob, cred, mainThreadLegacyKeyCache);
  }
  const w = pool[nextWorkerIdx % pool.length];
  nextWorkerIdx = (nextWorkerIdx + 1) % pool.length;
  const id = ++msgSeq;
  const buf = await encryptedBlob.arrayBuffer();
  const legacyPassword = typeof keyOrPassword === 'string' ? keyOrPassword : keyOrPassword?.password || null;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    w.postMessage(
      { type: 'decrypt', id, encryptedBytes: buf, mimeType: encryptedBlob.type, legacyPassword },
      [buf]
    );
  });
}
