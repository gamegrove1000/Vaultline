import test from 'node:test';
import assert from 'node:assert/strict';
import { formatDuration, shouldCreateVideoProxy, VIDEO_PROXY_MAX_BYTES } from '../src/videoPreview.js';
import { encryptImageFile, decryptImageBlob, encryptMetadata, decryptMetadata } from '../src/crypto.js';

test('formatDuration formats seconds into M:SS and H:MM:SS', () => {
  assert.equal(formatDuration(0), '0:00');
  assert.equal(formatDuration(42), '0:42');
  assert.equal(formatDuration(125), '2:05');
  assert.equal(formatDuration(3665), '1:01:05');
  assert.equal(formatDuration(null), '0:00');
});

test('shouldCreateVideoProxy enforces the 300 MB limit', () => {
  assert.equal(shouldCreateVideoProxy(1024 * 1024), true);
  assert.equal(shouldCreateVideoProxy(VIDEO_PROXY_MAX_BYTES - 1), true);
  assert.equal(shouldCreateVideoProxy(VIDEO_PROXY_MAX_BYTES), false);
  assert.equal(shouldCreateVideoProxy(500 * 1024 * 1024), false);
});

test('video thumbnail, 480p proxy, and duration metadata encrypt and decrypt cleanly', async () => {
  const password = 'video-password';
  const thumbFile = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], 'clip.thumb.jpg', { type: 'image/jpeg' });
  const proxyFile = new File([new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112])], 'clip.480p.mp4', { type: 'video/mp4' });
  const metadata = { filename: 'clip.mp4', isVideo: true, duration: 75.4, dateTaken: '2026-01-01T00:00:00.000Z' };

  const [{ encryptedBlob: encThumb }, { encryptedBlob: encProxy }, encMeta] = await Promise.all([
    encryptImageFile(thumbFile, password),
    encryptImageFile(proxyFile, password),
    encryptMetadata(metadata, password),
  ]);

  const [decThumb, decProxy, decMeta] = await Promise.all([
    decryptImageBlob(encThumb, password),
    decryptImageBlob(encProxy, password),
    decryptMetadata(encMeta, password),
  ]);

  assert.equal(decThumb.type, 'image/jpeg');
  assert.equal(decProxy.type, 'video/mp4');
  assert.equal(decMeta.isVideo, true);
  assert.equal(decMeta.duration, 75.4);
});
