import { decryptImageBlob } from './crypto.js';

let workerInstance = null;
let msgSeq = 0;
const pending = new Map();

function getWorker() {
  if (typeof Worker === 'undefined') return null;
  if (!workerInstance) {
    workerInstance = new Worker(new URL('./decryptWorker.js', import.meta.url), { type: 'module' });
    workerInstance.onmessage = (e) => {
      const { id, ok, buffer, mimeType, error } = e.data;
      const entry = pending.get(id);
      if (!entry) return;
      pending.delete(id);
      if (ok) {
        entry.resolve(new Blob([buffer], { type: mimeType }));
      } else {
        entry.reject(new Error(error));
      }
    };
  }
  return workerInstance;
}

/**
 * Decrypt an encrypted blob off the main UI thread via Web Worker.
 * Falls back to main thread in non-Worker environments (e.g. Node tests).
 */
export async function decryptBlobOffThread(encryptedBlob, password) {
  const w = getWorker();
  if (!w) {
    return decryptImageBlob(encryptedBlob, password);
  }
  const id = ++msgSeq;
  const buf = await encryptedBlob.arrayBuffer();
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    w.postMessage(
      { id, encryptedBytes: buf, mimeType: encryptedBlob.type, password },
      [buf]
    );
  });
}
