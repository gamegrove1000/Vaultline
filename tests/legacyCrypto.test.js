import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import sodium from 'libsodium-wrappers-sumo';
import * as legacyCrypto from '../src/legacyCrypto.js';
import {
  decryptImageBlob,
  decryptMetadata,
  unwrapMasterKey,
  verifyMasterKey,
  unlockAccountKey,
} from '../src/crypto.js';

function frameChunk(chunkBytes) {
  const framed = new Uint8Array(4 + chunkBytes.length);
  new DataView(framed.buffer).setUint32(0, chunkBytes.length, true);
  framed.set(chunkBytes, 4);
  return framed;
}

test('legacyCrypto module contains required comment and exact compatibility bytes', () => {
  const src = fs.readFileSync('src/legacyCrypto.js', 'utf8');
  assert.match(src, /LEGACY: do not rename, it would break decryption/);

  const expectedKeyCheck = Buffer.from('5641554c544c494e455f4b45595f4f4b', 'hex').toString('utf8');
  const expectedRecoveryPrefix = Buffer.from(
    '7661756c746c696e652d7265636f766572792d617574682d76313a',
    'hex'
  ).toString('utf8');

  assert.equal(legacyCrypto.LEGACY_FILE_MAGIC_V1, 'VLT1');
  assert.equal(legacyCrypto.LEGACY_FILE_MAGIC_V2, 'VLT2');
  assert.equal(legacyCrypto.FILE_MAGIC_V3, 'VLT3');
  assert.equal(legacyCrypto.LEGACY_META_MAGIC_V1, 'VLTM');
  assert.equal(legacyCrypto.META_MAGIC_V3, 'VLM3');
  assert.equal(legacyCrypto.WRAP_KEY_MAGIC, 'VLTW');
  assert.equal(legacyCrypto.LEGACY_KEY_CHECK_PLAINTEXT, expectedKeyCheck);
  assert.equal(legacyCrypto.LEGACY_KEY_CHECK_AAD, 'VLT_CHECK');
  assert.equal(legacyCrypto.LEGACY_KDF_CONTEXT_FILE, 'VLT3FILE');
  assert.equal(legacyCrypto.LEGACY_KDF_CONTEXT_META, 'VLT3META');
  assert.equal(legacyCrypto.LEGACY_RECOVERY_AUTH_PREFIX, expectedRecoveryPrefix);
});

test('raw byte-exact legacy VLT1, VLT2, VLT3, VLTM, VLM3, VLTW, keyCheck, and recovery hash remain compatible', async () => {
  await sodium.ready;
  const password = 'legacy-compat-password-2026';
  const sampleBytes = new Uint8Array([255, 216, 255, 224, 1, 2, 3, 4, 5, 6, 7, 8]);
  const mimeBytes = new TextEncoder().encode('image/jpeg');

  // 1. Raw VLT1 single-shot blob
  {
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
    const plain = new Uint8Array(1 + mimeBytes.length + sampleBytes.length);
    plain[0] = mimeBytes.length;
    plain.set(mimeBytes, 1);
    plain.set(sampleBytes, 1 + mimeBytes.length);

    const header = new TextEncoder().encode('VLT1');
    const cipher = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(plain, header, null, nonce, key);
    const blobBytes = new Uint8Array(header.length + salt.length + nonce.length + cipher.length);
    blobBytes.set(header, 0);
    blobBytes.set(salt, header.length);
    blobBytes.set(nonce, header.length + salt.length);
    blobBytes.set(cipher, header.length + salt.length + nonce.length);

    const decrypted = await decryptImageBlob(new Blob([blobBytes]), password);
    assert.equal(decrypted.type, 'image/jpeg');
    assert.deepEqual(new Uint8Array(await decrypted.arrayBuffer()), sampleBytes);
  }

  // 2. Raw VLT2 chunked secretstream blob
  {
    const salt = sodium.randombytes_buf(sodium.crypto_pwhash_SALTBYTES);
    const key = sodium.crypto_pwhash(
      32,
      password,
      salt,
      sodium.crypto_pwhash_OPSLIMIT_INTERACTIVE,
      sodium.crypto_pwhash_MEMLIMIT_INTERACTIVE,
      sodium.crypto_pwhash_ALG_ARGON2ID13
    );
    const init = sodium.crypto_secretstream_xchacha20poly1305_init_push(key);
    const mimePlain = new Uint8Array(1 + mimeBytes.length);
    mimePlain[0] = mimeBytes.length;
    mimePlain.set(mimeBytes, 1);
    const c0 = sodium.crypto_secretstream_xchacha20poly1305_push(
      init.state,
      mimePlain,
      null,
      sodium.crypto_secretstream_xchacha20poly1305_TAG_MESSAGE
    );
    const c1 = sodium.crypto_secretstream_xchacha20poly1305_push(
      init.state,
      sampleBytes,
      null,
      sodium.crypto_secretstream_xchacha20poly1305_TAG_FINAL
    );

    const header = new TextEncoder().encode('VLT2');
    const prefix = new Uint8Array(header.length + salt.length + init.header.length);
    prefix.set(header, 0);
    prefix.set(salt, header.length);
    prefix.set(init.header, header.length + salt.length);

    const decrypted = await decryptImageBlob(
      new Blob([prefix, frameChunk(c0), frameChunk(c1)]),
      password
    );
    assert.equal(decrypted.type, 'image/jpeg');
    assert.deepEqual(new Uint8Array(await decrypted.arrayBuffer()), sampleBytes);
  }

  // 3. Raw VLTM metadata blob
  {
    const metaObj = { filename: 'legacy-trip.jpg', dateTaken: '2024-05-01T10:00:00.000Z' };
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
    const header = new TextEncoder().encode('VLTM');
    const plain = new TextEncoder().encode(JSON.stringify(metaObj));
    const cipher = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(plain, header, null, nonce, key);
    const blobBytes = new Uint8Array(header.length + salt.length + nonce.length + cipher.length);
    blobBytes.set(header, 0);
    blobBytes.set(salt, header.length);
    blobBytes.set(nonce, header.length + salt.length);
    blobBytes.set(cipher, header.length + salt.length + nonce.length);

    const decryptedMeta = await decryptMetadata(new Blob([blobBytes]), password);
    assert.deepEqual(decryptedMeta, metaObj);
  }

  // 4. Raw VLT3 + VLM3 blobs using VLT3FILE / VLT3META KDF contexts
  {
    const { accountKey } = await unlockAccountKey(password);
    const subkeyBytes = new Uint8Array([9, 8, 7, 6, 5, 4, 3, 2]);
    const subkeyId = new DataView(subkeyBytes.buffer).getBigUint64(0, true);

    const fileKey = sodium.crypto_kdf_derive_from_key(32, subkeyId, 'VLT3FILE', accountKey);
    const init = sodium.crypto_secretstream_xchacha20poly1305_init_push(fileKey);
    const mimePlain = new Uint8Array(1 + mimeBytes.length);
    mimePlain[0] = mimeBytes.length;
    mimePlain.set(mimeBytes, 1);
    const c0 = sodium.crypto_secretstream_xchacha20poly1305_push(
      init.state,
      mimePlain,
      null,
      sodium.crypto_secretstream_xchacha20poly1305_TAG_MESSAGE
    );
    const c1 = sodium.crypto_secretstream_xchacha20poly1305_push(
      init.state,
      sampleBytes,
      null,
      sodium.crypto_secretstream_xchacha20poly1305_TAG_FINAL
    );
    const v3Header = new TextEncoder().encode('VLT3');
    const v3Prefix = new Uint8Array(v3Header.length + subkeyBytes.length + init.header.length);
    v3Prefix.set(v3Header, 0);
    v3Prefix.set(subkeyBytes, v3Header.length);
    v3Prefix.set(init.header, v3Header.length + subkeyBytes.length);

    const decV3 = await decryptImageBlob(new Blob([v3Prefix, frameChunk(c0), frameChunk(c1)]), accountKey);
    assert.equal(decV3.type, 'image/jpeg');
    assert.deepEqual(new Uint8Array(await decV3.arrayBuffer()), sampleBytes);

    const metaObj = { filename: 'v3-item.jpg', width: 1200, height: 900 };
    const itemKey = sodium.crypto_kdf_derive_from_key(32, subkeyId, 'VLT3META', accountKey);
    const nonce = sodium.randombytes_buf(sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES);
    const mHeader = new TextEncoder().encode('VLM3');
    const mCipher = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
      new TextEncoder().encode(JSON.stringify(metaObj)),
      mHeader,
      null,
      nonce,
      itemKey
    );
    const mBytes = new Uint8Array(mHeader.length + subkeyBytes.length + nonce.length + mCipher.length);
    mBytes.set(mHeader, 0);
    mBytes.set(subkeyBytes, mHeader.length);
    mBytes.set(nonce, mHeader.length + subkeyBytes.length);
    mBytes.set(mCipher, mHeader.length + subkeyBytes.length + nonce.length);

    const decV3Meta = await decryptMetadata(new Blob([mBytes]), accountKey);
    assert.deepEqual(decV3Meta, metaObj);
  }

  // 5. Raw VLTW wrapped master key, keyCheck (with VLT_CHECK AAD), and recovery_auth_hash
  {
    const masterKey = sodium.randombytes_buf(32);
    const salt = sodium.randombytes_buf(sodium.crypto_pwhash_SALTBYTES);
    const nonce = sodium.randombytes_buf(sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES);
    const wrapKey = sodium.crypto_pwhash(
      32,
      password,
      salt,
      sodium.crypto_pwhash_OPSLIMIT_INTERACTIVE,
      sodium.crypto_pwhash_MEMLIMIT_INTERACTIVE,
      sodium.crypto_pwhash_ALG_ARGON2ID13
    );
    const wrapHeader = new TextEncoder().encode('VLTW');
    const wrapCipher = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
      masterKey,
      wrapHeader,
      null,
      nonce,
      wrapKey
    );
    const wrapped = new Uint8Array(wrapHeader.length + salt.length + nonce.length + wrapCipher.length);
    wrapped.set(wrapHeader, 0);
    wrapped.set(salt, wrapHeader.length);
    wrapped.set(nonce, wrapHeader.length + salt.length);
    wrapped.set(wrapCipher, wrapHeader.length + salt.length + nonce.length);

    const unwrapped = await unwrapMasterKey(sodium.to_base64(wrapped), password);
    assert.deepEqual(unwrapped, masterKey);

    const kcNonce = sodium.randombytes_buf(sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES);
    const kcPlaintext = new Uint8Array(Buffer.from('5641554c544c494e455f4b45595f4f4b', 'hex'));
    const kcAad = new TextEncoder().encode('VLT_CHECK');
    const kcCipher = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
      kcPlaintext,
      kcAad,
      null,
      kcNonce,
      masterKey
    );
    const kcCombined = new Uint8Array(kcNonce.length + kcCipher.length);
    kcCombined.set(kcNonce, 0);
    kcCombined.set(kcCipher, kcNonce.length);
    assert.equal(await verifyMasterKey(masterKey, sodium.to_base64(kcCombined)), true);

    const masterHex = Buffer.from(masterKey).toString('hex');
    const expectedPrefix = Buffer.from(
      '7661756c746c696e652d7265636f766572792d617574682d76313a',
      'hex'
    ).toString('utf8');
    const hashFromLegacyConstant = createHash('sha256')
      .update(`${legacyCrypto.LEGACY_RECOVERY_AUTH_PREFIX}${masterHex}`)
      .digest('hex');
    const hashFromHexPrefix = createHash('sha256')
      .update(`${expectedPrefix}${masterHex}`)
      .digest('hex');
    assert.equal(hashFromLegacyConstant, hashFromHexPrefix);
  }
});
