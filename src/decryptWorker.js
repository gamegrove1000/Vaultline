import { decryptImageBlob, wipeSessionKey } from './crypto.js';

let workerAccountKey = null;
const legacyKeyCache = new Map();

self.onmessage = async (event) => {
  const msg = event.data || {};

  if (msg.type === 'initKey') {
    wipeSessionKey(workerAccountKey);
    workerAccountKey = msg.accountKeyBytes ? new Uint8Array(msg.accountKeyBytes) : null;
    self.postMessage({ type: 'keyReady', ok: true });
    return;
  }

  if (msg.type === 'clearKey') {
    wipeSessionKey(workerAccountKey);
    workerAccountKey = null;
    for (const k of legacyKeyCache.values()) wipeSessionKey(k);
    legacyKeyCache.clear();
    return;
  }

  const { id, encryptedBytes, mimeType, legacyPassword } = msg;
  try {
    const blob = new Blob([encryptedBytes], { type: 'application/octet-stream' });
    const cred = workerAccountKey ? { accountKey: workerAccountKey, password: legacyPassword } : legacyPassword;
    const decrypted = await decryptImageBlob(blob, cred, legacyKeyCache);
    const outBuffer = await decrypted.arrayBuffer();
    self.postMessage(
      { id, ok: true, buffer: outBuffer, mimeType: mimeType || decrypted.type || 'image/jpeg' },
      [outBuffer]
    );
  } catch (err) {
    self.postMessage({ id, ok: false, error: err?.message || 'Decryption failed' });
  }
};
