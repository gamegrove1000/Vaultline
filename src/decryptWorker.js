import { decryptImageBlob } from './crypto.js';

self.onmessage = async (event) => {
  const { id, encryptedBytes, mimeType, password } = event.data;
  try {
    const blob = new Blob([encryptedBytes], { type: 'application/octet-stream' });
    const decrypted = await decryptImageBlob(blob, password);
    const outBuffer = await decrypted.arrayBuffer();
    self.postMessage(
      { id, ok: true, buffer: outBuffer, mimeType: mimeType || decrypted.type || 'image/jpeg' },
      [outBuffer]
    );
  } catch (err) {
    self.postMessage({ id, ok: false, error: err?.message || 'Decryption failed' });
  }
};
