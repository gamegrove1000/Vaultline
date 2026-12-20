import test from 'node:test';
import assert from 'node:assert/strict';
import {
  encryptImageFile,
  decryptImageBlob,
  generateRecoveryAndMasterKey,
  recoveryPhraseToMasterKey,
  createKeyCheck,
  verifyMasterKey,
  wrapMasterKey,
  unwrapMasterKey,
} from '../src/crypto.js';

test('encrypting then decrypting a file returns the identical file', async () => {
  const originalBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4, 5, 6, 7, 8]);
  const originalFile = new File([originalBytes], 'photo.png', { type: 'image/png' });
  const password = 'correct-horse-battery-staple';

  const { encryptedBlob } = await encryptImageFile(originalFile, password);
  const decryptedBlob = await decryptImageBlob(encryptedBlob, password);

  assert.equal(decryptedBlob.type, 'image/png');
  const decryptedBytes = new Uint8Array(await decryptedBlob.arrayBuffer());
  assert.deepEqual(decryptedBytes, originalBytes);
});

test('a wrong password fails to decrypt', async () => {
  const originalFile = new File([new Uint8Array([1, 2, 3, 4, 5])], 'test.jpg', { type: 'image/jpeg' });
  const { encryptedBlob } = await encryptImageFile(originalFile, 'right-password');

  await assert.rejects(
    () => decryptImageBlob(encryptedBlob, 'wrong-password'),
    { message: 'Wrong password or corrupted file.' }
  );
});

test('a corrupted file is detected and rejected', async () => {
  const originalFile = new File([new Uint8Array([10, 20, 30, 40, 50])], 'test.webp', { type: 'image/webp' });
  const password = 'my-secret-password';
  const { encryptedBlob } = await encryptImageFile(originalFile, password);

  const tamperedBytes = new Uint8Array(await encryptedBlob.arrayBuffer());
  tamperedBytes[tamperedBytes.length - 1] ^= 0xff;
  const tamperedBlob = new Blob([tamperedBytes], { type: 'application/octet-stream' });

  await assert.rejects(
    () => decryptImageBlob(tamperedBlob, password),
    { message: 'Wrong password or corrupted file.' }
  );
});

test('12-word recovery phrase restores the exact master key', async () => {
  const { phrase, masterKey } = await generateRecoveryAndMasterKey();

  assert.equal(phrase.split(' ').length, 12);

  const restoredKey = await recoveryPhraseToMasterKey(`  ${phrase.toUpperCase()}  `);
  assert.deepEqual(restoredKey, masterKey);

  await assert.rejects(
    () => recoveryPhraseToMasterKey('only three words'),
    { message: 'Please enter exactly 12 words.' }
  );
});

test('master key wrap/unwrap, phrase verification, and password change preserve the master key', async () => {
  const { phrase, masterKey } = await generateRecoveryAndMasterKey();
  const keyCheck = await createKeyCheck(masterKey);
  const wrapped = await wrapMasterKey(masterKey, 'old-password');

  // Login with old password
  const unwrapped = await unwrapMasterKey(wrapped, 'old-password');
  assert.deepEqual(unwrapped, masterKey);

  // Wrong password fails
  await assert.rejects(() => unwrapMasterKey(wrapped, 'wrong-password'), {
    message: 'Wrong password.',
  });

  // Test recovery phrase verification without changing anything
  const candidate = await recoveryPhraseToMasterKey(phrase);
  assert.equal(await verifyMasterKey(candidate, keyCheck), true);

  const other = await generateRecoveryAndMasterKey();
  assert.equal(await verifyMasterKey(other.masterKey, keyCheck), false);

  // Change password / recover account re-wraps the same master key
  const rewrapped = await wrapMasterKey(candidate, 'new-password');
  const unlockedWithNew = await unwrapMasterKey(rewrapped, 'new-password');
  assert.deepEqual(unlockedWithNew, masterKey);
});

import exifr from 'exifr';
import { encryptMetadata, decryptMetadata } from '../src/crypto.js';
import { restoreDateTakenInFile } from '../src/metadata.js';

test('metadata is encrypted (no plain text) and decrypts back identically', async () => {
  const metadata = {
    filename: 'vacation-secret.jpg',
    mimeType: 'image/jpeg',
    dateTaken: '2022-07-04T15:20:30.000Z',
    gps: { latitude: 37.7749, longitude: -122.4194 },
    camera: 'Apple iPhone 15 Pro',
    width: 4032,
    height: 3024,
    orientation: 1,
  };
  const password = 'meta-password-123';

  const encryptedMetaBlob = await encryptMetadata(metadata, password);
  const rawText = new TextDecoder().decode(new Uint8Array(await encryptedMetaBlob.arrayBuffer()));

  assert.equal(rawText.includes('vacation-secret.jpg'), false);
  assert.equal(rawText.includes('iPhone 15 Pro'), false);
  assert.equal(rawText.includes('37.7749'), false);

  const decrypted = await decryptMetadata(encryptedMetaBlob, password);
  assert.deepEqual(decrypted, metadata);
});

test('restoreDateTakenInFile writes original dateTaken into JPEG EXIF', async () => {
  // Minimal valid JPEG (SOI + APP0 + SOS + EOI)
  const minimalJpeg = new Uint8Array([
    0xff, 0xd8,
    0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
    0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00,
    0xff, 0xd9,
  ]);
  const jpegBlob = new Blob([minimalJpeg], { type: 'image/jpeg' });
  const originalDate = new Date(2021, 4, 10, 9, 15, 30); // May 10, 2021 09:15:30 local

  const restoredBlob = await restoreDateTakenInFile(jpegBlob, {
    filename: 'old-trip.jpg',
    dateTaken: originalDate.toISOString(),
  });

  const parsed = await exifr.parse(new Uint8Array(await restoredBlob.arrayBuffer()), { exif: true });
  assert.ok(parsed?.DateTimeOriginal instanceof Date);
  assert.equal(parsed.DateTimeOriginal.getFullYear(), 2021);
  assert.equal(parsed.DateTimeOriginal.getMonth(), 4);
  assert.equal(parsed.DateTimeOriginal.getDate(), 10);
});

import { deriveKeyWithSalt } from '../src/crypto.js';

test('batch encrypting 55 files with deriveKeyWithSalt is fast and decrypts cleanly', async () => {
  const password = 'batch-password';
  const prederived = await deriveKeyWithSalt(password);

  const encryptedPhotos = [];
  for (let i = 0; i < 55; i++) {
    const file = new File([new Uint8Array([i, 1, 2, 3])], `img-${i}.jpg`, { type: 'image/jpeg' });
    const { encryptedBlob } = await encryptImageFile(file, null, prederived);
    encryptedPhotos.push(encryptedBlob);
  }

  const decrypted = await decryptImageBlob(encryptedPhotos[54], password);
  assert.deepEqual(new Uint8Array(await decrypted.arrayBuffer()), new Uint8Array([54, 1, 2, 3]));
});

import sodium from 'libsodium-wrappers-sumo';
import { uploadEncryptedStreamToR2 } from '../src/r2Upload.js';

test('VLT2 4 MB secretstream encrypts multi-chunk (9 MB) file and decrypts identically', async () => {
  const size = 9 * 1024 * 1024; // 9 MB -> 3 chunks (4 MB + 4 MB + 1 MB)
  const bigBytes = new Uint8Array(size);
  bigBytes[0] = 42;
  bigBytes[4 * 1024 * 1024] = 99;
  bigBytes[size - 1] = 77;

  const bigFile = new File([bigBytes], 'big-video.mp4', { type: 'video/mp4' });
  const password = 'stream-password';

  const { encryptedBlob } = await encryptImageFile(bigFile, password);
  const magic = new TextDecoder().decode(new Uint8Array(await encryptedBlob.slice(0, 4).arrayBuffer()));
  assert.equal(magic, 'VLT2');

  const decrypted = await decryptImageBlob(encryptedBlob, password);
  assert.equal(decrypted.type, 'video/mp4');
  const outBytes = new Uint8Array(await decrypted.arrayBuffer());
  assert.equal(outBytes.length, size);
  assert.equal(outBytes[0], 42);
  assert.equal(outBytes[4 * 1024 * 1024], 99);
  assert.equal(outBytes[size - 1], 77);
});

test('backward compatibility: legacy VLT1 blob still decrypts cleanly', async () => {
  await sodium.ready;
  const password = 'legacy-password';
  const salt = sodium.randombytes_buf(sodium.crypto_pwhash_SALTBYTES);
  const nonce = sodium.randombytes_buf(sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES);
  const key = sodium.crypto_pwhash(
    32,
    password,
    salt,
    sodium.crypto_pwhash_OPSLIMIT_INTERACTIVE,
    sodium.crypto_pwhash_MEMLIMIT_INTERACTIVE,
    sodium.crypto_pwhash_ALG_ARGON2ID13
  );

  const mime = new TextEncoder().encode('image/png');
  const img = new Uint8Array([1, 2, 3, 4, 5]);
  const plain = new Uint8Array(1 + mime.length + img.length);
  plain[0] = mime.length;
  plain.set(mime, 1);
  plain.set(img, 1 + mime.length);

  const header = new TextEncoder().encode('VLT1');
  const cipher = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(plain, header, null, nonce, key);
  const v1 = new Uint8Array(header.length + salt.length + nonce.length + cipher.length);
  v1.set(header, 0);
  v1.set(salt, header.length);
  v1.set(nonce, header.length + salt.length);
  v1.set(cipher, header.length + salt.length + nonce.length);

  const decrypted = await decryptImageBlob(new Blob([v1]), password);
  assert.equal(decrypted.type, 'image/png');
  assert.deepEqual(new Uint8Array(await decrypted.arrayBuffer()), img);
});

test('R2 multipart upload buffers >=5 MB parts and reassembles a valid VLT2 file', async () => {
  const size = 9 * 1024 * 1024;
  const bytes = new Uint8Array(size);
  bytes[0] = 11;
  bytes[size - 1] = 22;
  const file = new File([bytes], 'clip.mp4', { type: 'video/mp4' });
  const password = 'r2-password';

  const uploadedParts = [];
  let completed = false;

  const mockFetch = async (url, init) => {
    if (url.endsWith('/multipart/create')) {
      return new Response(JSON.stringify({ uploadId: 'up-123' }), { status: 200 });
    }
    if (url.includes('/multipart/part')) {
      const partBytes = new Uint8Array(init.body);
      uploadedParts.push(partBytes);
      return new Response(JSON.stringify({ etag: `etag-${uploadedParts.length}` }), { status: 200 });
    }
    if (url.endsWith('/multipart/complete')) {
      completed = true;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    return new Response('Not found', { status: 404 });
  };

  const res = await uploadEncryptedStreamToR2({
    file,
    password,
    workerUrl: 'https://worker.example.com',
    objectKey: 'clip.vlt2',
    fetchFn: mockFetch,
  });

  assert.equal(completed, true);
  assert.equal(res.partsCount, 2);
  assert.ok(uploadedParts[0].length >= 5 * 1024 * 1024); // R2 non-final part >= 5 MB

  const reassembled = new Blob(uploadedParts, { type: 'application/octet-stream' });
  const decrypted = await decryptImageBlob(reassembled, password);
  const out = new Uint8Array(await decrypted.arrayBuffer());
  assert.equal(out[0], 11);
  assert.equal(out[size - 1], 22);
});
