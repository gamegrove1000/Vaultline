import sodium from 'libsodium-wrappers-sumo';
import { entropyToMnemonic, mnemonicToEntropy } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import {
  LEGACY_FILE_MAGIC_V1,
  LEGACY_FILE_MAGIC_V2,
  FILE_MAGIC_V3,
  LEGACY_META_MAGIC_V1,
  META_MAGIC_V3,
  WRAP_KEY_MAGIC,
  LEGACY_KEY_CHECK_PLAINTEXT,
  LEGACY_KEY_CHECK_AAD,
  LEGACY_KDF_CONTEXT_FILE,
  LEGACY_KDF_CONTEXT_META,
} from './legacyCrypto.js';

export const CHUNK_SIZE = 4 * 1024 * 1024; // 4 MB plaintext chunks

const MAGIC_HEADER = new TextEncoder().encode(LEGACY_FILE_MAGIC_V1); // v1: single-shot XChaCha20-Poly1305
const STREAM_HEADER = new TextEncoder().encode(LEGACY_FILE_MAGIC_V2); // v2: 4 MB chunked secretstream (legacy per-batch salt)
const STREAM_V3_HEADER = new TextEncoder().encode(FILE_MAGIC_V3); // v3: per-file KDF subkey from accountKey (zero Argon2 per file)
const META_HEADER = new TextEncoder().encode(LEGACY_META_MAGIC_V1); // legacy encrypted metadata header
const META_V3_HEADER = new TextEncoder().encode(META_MAGIC_V3); // v3: per-item KDF subkey metadata (zero Argon2 per item)
const WRAP_HEADER = new TextEncoder().encode(WRAP_KEY_MAGIC); // 4-byte wrapped master key header
const KEY_CHECK_PLAINTEXT = new TextEncoder().encode(LEGACY_KEY_CHECK_PLAINTEXT);
const KEY_CHECK_AAD = new TextEncoder().encode(LEGACY_KEY_CHECK_AAD);
const KDF_CONTEXT_FILE = LEGACY_KDF_CONTEXT_FILE; // 8-byte libsodium KDF context
const KDF_CONTEXT_META = LEGACY_KDF_CONTEXT_META; // 8-byte libsodium KDF context

let legacyPerFileArgon2Flag = false;

export function setLegacyPerFileArgon2Flag(enabled) {
  legacyPerFileArgon2Flag = Boolean(enabled);
  try {
    if (typeof localStorage !== 'undefined') {
      if (legacyPerFileArgon2Flag) localStorage.setItem('subern_flag_legacy_crypto', '1');
      else localStorage.removeItem('subern_flag_legacy_crypto');
    }
  } catch {
    // ignore in Node tests
  }
}

export function isLegacyPerFileArgon2Enabled() {
  try {
    if (typeof localStorage !== 'undefined' && localStorage.getItem('subern_flag_legacy_crypto') === '1') {
      return true;
    }
  } catch {
    // ignore
  }
  return legacyPerFileArgon2Flag;
}

/**
 * Safely zero out a key buffer in memory.
 */
export function wipeSessionKey(key) {
  if (!key || !(key instanceof Uint8Array)) return;
  try {
    sodium.memzero(key);
  } catch {
    key.fill(0);
  }
}

/**
 * Derive a 32-byte account unlock key ONCE on app unlock using Argon2id MODERATE preset.
 * Never call this per photo, per thumbnail, or per metadata item.
 */
export async function unlockAccountKey(password, salt = null) {
  if (!password) throw new Error('Please enter a password.');
  await sodium.ready;
  const usedSalt = salt || sodium.randombytes_buf(sodium.crypto_pwhash_SALTBYTES);
  const accountKey = sodium.crypto_pwhash(
    sodium.crypto_kdf_KEYBYTES,
    password,
    usedSalt,
    sodium.crypto_pwhash_OPSLIMIT_MODERATE,
    sodium.crypto_pwhash_MEMLIMIT_MODERATE,
    sodium.crypto_pwhash_ALG_ARGON2ID13
  );
  return { accountKey, salt: usedSalt };
}

function randomSubkeyId() {
  const bytes = sodium.randombytes_buf(8);
  const view = new DataView(bytes.buffer, bytes.byteOffset, 8);
  const id = view.getBigUint64(0, true);
  return { id, bytes };
}

function readSubkeyId(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, 8);
  return view.getBigUint64(0, true);
}

function extractAccountKey(keyOrPrederived) {
  if (keyOrPrederived instanceof Uint8Array && keyOrPrederived.length === 32) return keyOrPrederived;
  if (keyOrPrederived?.accountKey instanceof Uint8Array && keyOrPrederived.accountKey.length === 32) {
    return keyOrPrederived.accountKey;
  }
  return null;
}

/**
 * Derive a 32-byte encryption key from a password and 16-byte salt using Argon2id.
 */
async function deriveKey(password, salt) {
  await sodium.ready;
  return sodium.crypto_pwhash(
    sodium.crypto_aead_xchacha20poly1305_ietf_KEYBYTES,
    password,
    salt,
    sodium.crypto_pwhash_OPSLIMIT_INTERACTIVE,
    sodium.crypto_pwhash_MEMLIMIT_INTERACTIVE,
    sodium.crypto_pwhash_ALG_ARGON2ID13
  );
}

/**
 * Derive a 32-byte encryption key from a password and a fresh random 16-byte salt using Argon2id.
 * Call once per batch of photos so 50+ photos encrypt in <1s instead of running Argon2id per file.
 */
export async function deriveKeyWithSalt(password) {
  if (!password) throw new Error('Please enter a password.');
  await sodium.ready;
  const salt = sodium.randombytes_buf(sodium.crypto_pwhash_SALTBYTES);
  const key = await deriveKey(password, salt);
  return { key, salt };
}

function frameChunk(chunkBytes) {
  const framed = new Uint8Array(4 + chunkBytes.length);
  new DataView(framed.buffer).setUint32(0, chunkBytes.length, true);
  framed.set(chunkBytes, 4);
  return framed;
}

/**
 * Stream-encrypt any File (photos or 2 GB+ videos) in 4 MB chunks using libsodium secretstream.
 * - VLT3 (default when accountKey is provided & legacy flag is off):
 *   [4B "VLT3" | 8B random subkeyId | 24B secretstream header | (4B uint32LE len + encrypted chunk)*]
 *   Derives a unique per-file subkey via crypto_kdf_derive_from_key (zero Argon2id per file).
 * - VLT2 (legacy fallback):
 *   [4B "VLT2" | 16B salt | 24B secretstream header | (4B uint32LE len + encrypted chunk)*]
 */
export async function encryptFileStream(file, password, prederived = null, onChunk) {
  if (!file) throw new Error('Please pick a file first.');
  const accountKey = extractAccountKey(prederived) || extractAccountKey(password);
  const useV3 = Boolean(accountKey) && !isLegacyPerFileArgon2Enabled();
  if (!useV3 && !prederived && !password) throw new Error('Please enter a password.');
  if (typeof onChunk !== 'function') throw new Error('onChunk callback is required.');

  await sodium.ready;

  let key;
  let ownsKey = false;
  let headerMagic;
  let headerMetaBytes;

  if (useV3) {
    const { id, bytes } = randomSubkeyId();
    key = sodium.crypto_kdf_derive_from_key(
      sodium.crypto_secretstream_xchacha20poly1305_KEYBYTES,
      id,
      KDF_CONTEXT_FILE,
      accountKey
    );
    ownsKey = true;
    headerMagic = STREAM_V3_HEADER;
    headerMetaBytes = bytes;
  } else {
    const salt = prederived?.salt ? prederived.salt : sodium.randombytes_buf(sodium.crypto_pwhash_SALTBYTES);
    key = prederived?.key ? prederived.key : await deriveKey(password, salt);
    ownsKey = !prederived?.key;
    headerMagic = STREAM_HEADER;
    headerMetaBytes = salt;
  }

  const mimeBytes = new TextEncoder().encode(file.type || 'application/octet-stream');
  if (mimeBytes.length > 255) {
    if (ownsKey) sodium.memzero(key);
    throw new Error('Unsupported file type.');
  }

  let state;
  try {
    const init = sodium.crypto_secretstream_xchacha20poly1305_init_push(key);
    state = init.state;

    // Emit file header: magic + (8B subkeyId or 16B salt) + 24B secretstream header
    const fileHeader = new Uint8Array(
      headerMagic.length + headerMetaBytes.length + init.header.length
    );
    fileHeader.set(headerMagic, 0);
    fileHeader.set(headerMetaBytes, headerMagic.length);
    fileHeader.set(init.header, headerMagic.length + headerMetaBytes.length);
    await onChunk(fileHeader);

    // Chunk 0: encrypted MIME type header
    const mimePlain = new Uint8Array(1 + mimeBytes.length);
    mimePlain[0] = mimeBytes.length;
    mimePlain.set(mimeBytes, 1);
    const mimeCipher = sodium.crypto_secretstream_xchacha20poly1305_push(
      state,
      mimePlain,
      null,
      file.size === 0
        ? sodium.crypto_secretstream_xchacha20poly1305_TAG_FINAL
        : sodium.crypto_secretstream_xchacha20poly1305_TAG_MESSAGE
    );
    sodium.memzero(mimePlain);
    await onChunk(frameChunk(mimeCipher));

    let encryptedSize = fileHeader.length + 4 + mimeCipher.length;

    // Stream file in 4 MB slices
    for (let offset = 0; offset < file.size; offset += CHUNK_SIZE) {
      const end = Math.min(offset + CHUNK_SIZE, file.size);
      const isLast = end >= file.size;
      const sliceBytes = new Uint8Array(await file.slice(offset, end).arrayBuffer());

      const tag = isLast
        ? sodium.crypto_secretstream_xchacha20poly1305_TAG_FINAL
        : sodium.crypto_secretstream_xchacha20poly1305_TAG_MESSAGE;

      const cipherChunk = sodium.crypto_secretstream_xchacha20poly1305_push(
        state,
        sliceBytes,
        null,
        tag
      );
      sodium.memzero(sliceBytes);

      const framed = frameChunk(cipherChunk);
      encryptedSize += framed.length;
      await onChunk(framed);
    }

    return { originalSize: file.size, encryptedSize, format: useV3 ? FILE_MAGIC_V3 : LEGACY_FILE_MAGIC_V2 };
  } finally {
    if (ownsKey) sodium.memzero(key);
  }
}

/**
 * Encrypt a File into a Blob using VLT2 (4 MB chunked secretstream).
 */
export async function encryptImageFile(file, password, prederived = null) {
  const parts = [];
  const { originalSize, encryptedSize } = await encryptFileStream(
    file,
    password,
    prederived,
    (chunk) => {
      parts.push(chunk);
    }
  );
  return {
    encryptedBlob: new Blob(parts, { type: 'application/octet-stream' }),
    originalSize,
    encryptedSize,
  };
}

function resolveCachedKey(password, salt, keyCache) {
  const saltHex = keyCache ? sodium.to_hex(salt) : null;
  let key = saltHex && keyCache.has(saltHex) ? keyCache.get(saltHex) : null;
  const fromCache = Boolean(key);
  if (key) return Promise.resolve({ key, saltHex, fromCache });

  return deriveKey(password, salt).then((derived) => {
    if (keyCache) keyCache.set(saltHex, derived);
    return { key: derived, saltHex, fromCache: false };
  });
}

async function decryptV1Blob(blob, password, keyCache) {
  const data = new Uint8Array(await blob.arrayBuffer());
  const headerLen = MAGIC_HEADER.length;
  const saltLen = sodium.crypto_pwhash_SALTBYTES;
  const nonceLen = sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES;
  const minLen = headerLen + saltLen + nonceLen + sodium.crypto_aead_xchacha20poly1305_ietf_ABYTES;

  if (data.length < minLen) {
    throw new Error('This file is not a valid Subern encrypted image.');
  }

  let offset = headerLen;
  const salt = data.slice(offset, offset + saltLen);
  offset += saltLen;
  const nonce = data.slice(offset, offset + nonceLen);
  offset += nonceLen;
  const ciphertext = data.slice(offset);

  const { key, saltHex, fromCache } = await resolveCachedKey(password, salt, keyCache);

  let plaintext;
  try {
    plaintext = sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(
      null,
      ciphertext,
      MAGIC_HEADER,
      nonce,
      key
    );
  } catch {
    if (!fromCache && !keyCache) sodium.memzero(key);
    if (keyCache && !fromCache) {
      sodium.memzero(key);
      keyCache.delete(saltHex);
    }
    throw new Error('Wrong password or corrupted file.');
  }

  if (!keyCache) sodium.memzero(key);

  const mimeLen = plaintext[0];
  const mimeType = new TextDecoder().decode(plaintext.slice(1, 1 + mimeLen));
  const imageBytes = plaintext.slice(1 + mimeLen);
  sodium.memzero(plaintext);

  return new Blob([imageBytes], { type: mimeType });
}

async function decryptV2Blob(blob, password, keyCache) {
  const headerLen = STREAM_HEADER.length;
  const saltLen = sodium.crypto_pwhash_SALTBYTES;
  const streamHeaderLen = sodium.crypto_secretstream_xchacha20poly1305_HEADERBYTES;
  const prefixLen = headerLen + saltLen + streamHeaderLen;

  if (blob.size < prefixLen + 4) {
    throw new Error('This file is not a valid Subern encrypted file.');
  }

  const prefix = new Uint8Array(await blob.slice(0, prefixLen).arrayBuffer());
  const salt = prefix.slice(headerLen, headerLen + saltLen);
  const streamHeader = prefix.slice(headerLen + saltLen, prefixLen);

  const { key, saltHex, fromCache } = await resolveCachedKey(password, salt, keyCache);

  let state;
  try {
    state = sodium.crypto_secretstream_xchacha20poly1305_init_pull(streamHeader, key);
  } catch {
    if (!fromCache && !keyCache) sodium.memzero(key);
    if (keyCache && !fromCache) {
      sodium.memzero(key);
      keyCache.delete(saltHex);
    }
    throw new Error('Wrong password or corrupted file.');
  }

  let offset = prefixLen;
  let mimeType = 'application/octet-stream';
  const outputChunks = [];
  let isFirstChunk = true;
  let sawFinal = false;

  try {
    while (offset < blob.size) {
      if (offset + 4 > blob.size) {
        throw new Error('Wrong password or corrupted file.');
      }
      const lenBuf = await blob.slice(offset, offset + 4).arrayBuffer();
      const chunkLen = new DataView(lenBuf).getUint32(0, true);
      offset += 4;

      if (chunkLen === 0 || offset + chunkLen > blob.size) {
        throw new Error('Wrong password or corrupted file.');
      }

      const cipherChunk = new Uint8Array(await blob.slice(offset, offset + chunkLen).arrayBuffer());
      offset += chunkLen;

      const pulled = sodium.crypto_secretstream_xchacha20poly1305_pull(state, cipherChunk, null);
      if (!pulled) {
        throw new Error('Wrong password or corrupted file.');
      }

      if (isFirstChunk) {
        const mimeLen = pulled.message[0];
        mimeType = new TextDecoder().decode(pulled.message.slice(1, 1 + mimeLen));
        isFirstChunk = false;
      } else {
        outputChunks.push(pulled.message);
      }

      if (pulled.tag === sodium.crypto_secretstream_xchacha20poly1305_TAG_FINAL) {
        sawFinal = true;
        break;
      }
    }

    if (!sawFinal) {
      throw new Error('Wrong password or corrupted file.');
    }
    return new Blob(outputChunks, { type: mimeType });
  } catch {
    if (!fromCache && !keyCache) sodium.memzero(key);
    if (keyCache && !fromCache) {
      sodium.memzero(key);
      keyCache.delete(saltHex);
    }
    throw new Error('Wrong password or corrupted file.');
  } finally {
    if (!keyCache) sodium.memzero(key);
  }
}

async function decryptV3Blob(blob, accountKey) {
  if (!accountKey || !(accountKey instanceof Uint8Array) || accountKey.length !== 32) {
    throw new Error('Unlocked account key is required to decrypt VLT3 files.');
  }
  const headerLen = STREAM_V3_HEADER.length;
  const subkeyIdLen = 8;
  const streamHeaderLen = sodium.crypto_secretstream_xchacha20poly1305_HEADERBYTES;
  const prefixLen = headerLen + subkeyIdLen + streamHeaderLen;

  if (blob.size < prefixLen + 4) {
    throw new Error('This file is not a valid Subern encrypted file.');
  }

  const prefix = new Uint8Array(await blob.slice(0, prefixLen).arrayBuffer());
  const subkeyBytes = prefix.slice(headerLen, headerLen + subkeyIdLen);
  const streamHeader = prefix.slice(headerLen + subkeyIdLen, prefixLen);
  const subkeyId = readSubkeyId(subkeyBytes);

  const fileKey = sodium.crypto_kdf_derive_from_key(
    sodium.crypto_secretstream_xchacha20poly1305_KEYBYTES,
    subkeyId,
    KDF_CONTEXT_FILE,
    accountKey
  );

  let state;
  try {
    state = sodium.crypto_secretstream_xchacha20poly1305_init_pull(streamHeader, fileKey);
  } catch {
    sodium.memzero(fileKey);
    throw new Error('Wrong key or corrupted file.');
  }

  let offset = prefixLen;
  let mimeType = 'application/octet-stream';
  const outputChunks = [];
  let isFirstChunk = true;
  let sawFinal = false;

  try {
    while (offset < blob.size) {
      if (offset + 4 > blob.size) throw new Error('Wrong key or corrupted file.');
      const lenBuf = await blob.slice(offset, offset + 4).arrayBuffer();
      const chunkLen = new DataView(lenBuf).getUint32(0, true);
      offset += 4;
      if (chunkLen === 0 || offset + chunkLen > blob.size) throw new Error('Wrong key or corrupted file.');

      const cipherChunk = new Uint8Array(await blob.slice(offset, offset + chunkLen).arrayBuffer());
      offset += chunkLen;

      const pulled = sodium.crypto_secretstream_xchacha20poly1305_pull(state, cipherChunk, null);
      if (!pulled) throw new Error('Wrong key or corrupted file.');

      if (isFirstChunk) {
        const mimeLen = pulled.message[0];
        mimeType = new TextDecoder().decode(pulled.message.slice(1, 1 + mimeLen));
        isFirstChunk = false;
      } else {
        outputChunks.push(pulled.message);
      }

      if (pulled.tag === sodium.crypto_secretstream_xchacha20poly1305_TAG_FINAL) {
        sawFinal = true;
        break;
      }
    }
    if (!sawFinal) throw new Error('Wrong key or corrupted file.');
    return new Blob(outputChunks, { type: mimeType });
  } catch {
    throw new Error('Wrong key or corrupted file.');
  } finally {
    sodium.memzero(fileKey);
  }
}

/**
 * Decrypt an encrypted Blob (supports VLT1, VLT2, and VLT3 per-file KDF secretstream).
 * Pass either a 32-byte `accountKey` (zero Argon2id) or legacy `password` + `keyCache`.
 */
export async function decryptImageBlob(blob, passwordOrKey, keyCache = null) {
  if (!blob) throw new Error('No encrypted file provided.');
  if (!passwordOrKey) throw new Error('Please enter a password or unlock key.');

  await sodium.ready;

  if (blob.size < 4) {
    throw new Error('This file is not a valid Subern encrypted image.');
  }

  const magic = new TextDecoder().decode(new Uint8Array(await blob.slice(0, 4).arrayBuffer()));
  if (magic === FILE_MAGIC_V3) {
    const accountKey = extractAccountKey(passwordOrKey);
    return decryptV3Blob(blob, accountKey);
  }
  const password = typeof passwordOrKey === 'string' ? passwordOrKey : passwordOrKey?.password;
  if (magic === LEGACY_FILE_MAGIC_V1) {
    return decryptV1Blob(blob, password, keyCache);
  }
  if (magic === LEGACY_FILE_MAGIC_V2) {
    return decryptV2Blob(blob, password, keyCache);
  }

  throw new Error('This file is not a valid Subern encrypted image.');
}

/**
 * Optional safe background upgrade from legacy VLT1/VLT2 to VLT3.
 * Verifies decrypted VLT3 bytes match decrypted legacy bytes before confirming.
 */
export async function upgradeOldFileToVlt3({ oldBlob, password, accountKey, keyCache = null }) {
  await sodium.ready;
  const plainLegacy = await decryptImageBlob(oldBlob, password, keyCache);
  const legacyBytes = new Uint8Array(await plainLegacy.arrayBuffer());
  const legacyHash = sodium.to_hex(sodium.crypto_generichash(32, legacyBytes));

  const tempFile = new File([legacyBytes], 'upgrade', { type: plainLegacy.type || 'application/octet-stream' });
  const { encryptedBlob: upgradedBlob } = await encryptImageFile(tempFile, null, { accountKey });

  // Verify before ever replacing or deleting old copy
  const plainNew = await decryptImageBlob(upgradedBlob, accountKey);
  const newBytes = new Uint8Array(await plainNew.arrayBuffer());
  const newHash = sodium.to_hex(sodium.crypto_generichash(32, newBytes));

  sodium.memzero(legacyBytes);
  sodium.memzero(newBytes);

  if (legacyHash !== newHash) {
    throw new Error('Upgrade verification failed; keeping original file untouched.');
  }
  return { upgradedBlob, verified: true, format: 'VLT3' };
}

/**
 * Generate a 12-word BIP39 recovery phrase and derive the 32-byte master key from it.
 */
export async function generateRecoveryAndMasterKey() {
  await sodium.ready;
  const entropy = sodium.randombytes_buf(16); // 128 bits = 12 BIP39 words
  const phrase = entropyToMnemonic(entropy, wordlist);
  const masterKey = sodium.crypto_generichash(
    sodium.crypto_aead_xchacha20poly1305_ietf_KEYBYTES,
    entropy
  );
  sodium.memzero(entropy);
  return { phrase, masterKey };
}

/**
 * Restore the 32-byte master key from a 12-word recovery phrase.
 */
export async function recoveryPhraseToMasterKey(phrase) {
  if (typeof phrase !== 'string' || !phrase.trim()) {
    throw new Error('Please enter your 12-word recovery phrase.');
  }
  const normalized = phrase.trim().toLowerCase().replace(/\s+/g, ' ');
  const words = normalized.split(' ');
  if (words.length !== 12) {
    throw new Error('Please enter exactly 12 words.');
  }

  await sodium.ready;
  let entropy;
  try {
    entropy = mnemonicToEntropy(normalized, wordlist);
  } catch {
    throw new Error('Invalid recovery phrase. Please check the words and order.');
  }

  const masterKey = sodium.crypto_generichash(
    sodium.crypto_aead_xchacha20poly1305_ietf_KEYBYTES,
    entropy
  );
  sodium.memzero(entropy);
  return masterKey;
}

/**
 * Create an encrypted verification tag using the master key (never exposes the key).
 */
export async function createKeyCheck(masterKey) {
  await sodium.ready;
  const nonce = sodium.randombytes_buf(sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES);
  const ciphertext = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
    KEY_CHECK_PLAINTEXT,
    KEY_CHECK_AAD,
    null,
    nonce,
    masterKey
  );
  const combined = new Uint8Array(nonce.length + ciphertext.length);
  combined.set(nonce, 0);
  combined.set(ciphertext, nonce.length);
  return sodium.to_base64(combined);
}

/**
 * Check whether a candidate master key matches an account's keyCheck without changing anything.
 */
export async function verifyMasterKey(masterKey, keyCheckBase64) {
  await sodium.ready;
  try {
    const combined = sodium.from_base64(keyCheckBase64);
    const nonceLen = sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES;
    if (combined.length <= nonceLen) return false;
    const nonce = combined.slice(0, nonceLen);
    const ciphertext = combined.slice(nonceLen);
    const decrypted = sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(
      null,
      ciphertext,
      KEY_CHECK_AAD,
      nonce,
      masterKey
    );
    return sodium.memcmp(decrypted, KEY_CHECK_PLAINTEXT);
  } catch {
    return false;
  }
}

/**
 * Encrypt (wrap) the 32-byte master key with a password-derived Argon2id key.
 * Only the wrapped result is ever stored or sent to a server.
 */
export async function wrapMasterKey(masterKey, password) {
  if (!password) throw new Error('Please enter a password.');
  await sodium.ready;

  const salt = sodium.randombytes_buf(sodium.crypto_pwhash_SALTBYTES);
  const nonce = sodium.randombytes_buf(sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES);
  const wrappingKey = await deriveKey(password, salt);

  const ciphertext = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
    masterKey,
    WRAP_HEADER,
    null,
    nonce,
    wrappingKey
  );
  sodium.memzero(wrappingKey);

  const output = new Uint8Array(
    WRAP_HEADER.length + salt.length + nonce.length + ciphertext.length
  );
  let offset = 0;
  output.set(WRAP_HEADER, offset);
  offset += WRAP_HEADER.length;
  output.set(salt, offset);
  offset += salt.length;
  output.set(nonce, offset);
  offset += nonce.length;
  output.set(ciphertext, offset);

  return sodium.to_base64(output);
}

/**
 * Decrypt (unwrap) the 32-byte master key using the user's password.
 */
export async function unwrapMasterKey(wrappedBase64, password) {
  if (!password) throw new Error('Please enter your password.');
  await sodium.ready;

  const data = sodium.from_base64(wrappedBase64);
  const headerLen = WRAP_HEADER.length;
  const saltLen = sodium.crypto_pwhash_SALTBYTES;
  const nonceLen = sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES;

  if (data.length < headerLen + saltLen + nonceLen + sodium.crypto_aead_xchacha20poly1305_ietf_ABYTES) {
    throw new Error('Corrupted account key data.');
  }
  for (let i = 0; i < headerLen; i++) {
    if (data[i] !== WRAP_HEADER[i]) {
      throw new Error('Corrupted account key data.');
    }
  }

  let offset = headerLen;
  const salt = data.slice(offset, offset + saltLen);
  offset += saltLen;
  const nonce = data.slice(offset, offset + nonceLen);
  offset += nonceLen;
  const ciphertext = data.slice(offset);

  const wrappingKey = await deriveKey(password, salt);
  try {
    const masterKey = sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(
      null,
      ciphertext,
      WRAP_HEADER,
      nonce,
      wrappingKey
    );
    sodium.memzero(wrappingKey);
    return masterKey;
  } catch {
    sodium.memzero(wrappingKey);
    throw new Error('Wrong password.');
  }
}

/**
 * Encrypt photo metadata JSON into an encrypted metadata Blob.
 * - VLM3 (when accountKey is provided & legacy flag is off):
 *   [4B "VLM3" | 8B random subkeyId | 24B nonce | ciphertext] — zero Argon2id per item
 * - VLTM (legacy):
 *   [4B "VLTM" | 16B salt | 24B nonce | ciphertext]
 */
export async function encryptMetadata(metadata, password, prederived = null) {
  if (!metadata || typeof metadata !== 'object') throw new Error('Metadata is required.');
  const accountKey = extractAccountKey(prederived) || extractAccountKey(password);
  const useV3 = Boolean(accountKey) && !isLegacyPerFileArgon2Enabled();
  if (!useV3 && !prederived && !password) throw new Error('Please enter a password.');

  await sodium.ready;

  const nonce = sodium.randombytes_buf(sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES);
  const plaintext = new TextEncoder().encode(JSON.stringify(metadata));

  if (useV3) {
    const { id, bytes: subkeyBytes } = randomSubkeyId();
    const itemKey = sodium.crypto_kdf_derive_from_key(
      sodium.crypto_aead_xchacha20poly1305_ietf_KEYBYTES,
      id,
      KDF_CONTEXT_META,
      accountKey
    );
    const ciphertext = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
      plaintext,
      META_V3_HEADER,
      null,
      nonce,
      itemKey
    );
    sodium.memzero(itemKey);
    sodium.memzero(plaintext);

    const output = new Uint8Array(META_V3_HEADER.length + subkeyBytes.length + nonce.length + ciphertext.length);
    let offset = 0;
    output.set(META_V3_HEADER, offset); offset += META_V3_HEADER.length;
    output.set(subkeyBytes, offset); offset += subkeyBytes.length;
    output.set(nonce, offset); offset += nonce.length;
    output.set(ciphertext, offset);
    return new Blob([output], { type: 'application/octet-stream' });
  }

  const salt = prederived?.salt ? prederived.salt : sodium.randombytes_buf(sodium.crypto_pwhash_SALTBYTES);
  const key = prederived?.key ? prederived.key : await deriveKey(password, salt);

  const ciphertext = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
    plaintext,
    META_HEADER,
    null,
    nonce,
    key
  );

  if (!prederived?.key) sodium.memzero(key);
  sodium.memzero(plaintext);

  const output = new Uint8Array(
    META_HEADER.length + salt.length + nonce.length + ciphertext.length
  );
  let offset = 0;
  output.set(META_HEADER, offset);
  offset += META_HEADER.length;
  output.set(salt, offset);
  offset += salt.length;
  output.set(nonce, offset);
  offset += nonce.length;
  output.set(ciphertext, offset);

  return new Blob([output], { type: 'application/octet-stream' });
}

/**
 * Decrypt an encrypted metadata Blob (supports both VLM3 and legacy VLTM).
 */
export async function decryptMetadata(blob, passwordOrKey, keyCache = null) {
  if (!blob) throw new Error('No encrypted metadata provided.');
  if (!passwordOrKey) throw new Error('Please enter a password.');

  await sodium.ready;

  const data = new Uint8Array(await blob.arrayBuffer());
  if (data.length < 4) throw new Error('This file is not valid Subern encrypted metadata.');
  const magic = new TextDecoder().decode(data.slice(0, 4));
  const nonceLen = sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES;

  if (magic === META_MAGIC_V3) {
    const accountKey = extractAccountKey(passwordOrKey);
    if (!accountKey) throw new Error('Unlocked account key is required for VLM3 metadata.');
    const minLen = 4 + 8 + nonceLen + sodium.crypto_aead_xchacha20poly1305_ietf_ABYTES;
    if (data.length < minLen) throw new Error('This file is not valid Subern encrypted metadata.');
    const subkeyId = readSubkeyId(data.slice(4, 12));
    const nonce = data.slice(12, 12 + nonceLen);
    const ciphertext = data.slice(12 + nonceLen);
    const itemKey = sodium.crypto_kdf_derive_from_key(
      sodium.crypto_aead_xchacha20poly1305_ietf_KEYBYTES,
      subkeyId,
      KDF_CONTEXT_META,
      accountKey
    );
    try {
      const plaintext = sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(null, ciphertext, META_V3_HEADER, nonce, itemKey);
      const json = new TextDecoder().decode(plaintext);
      sodium.memzero(plaintext);
      return JSON.parse(json);
    } catch {
      throw new Error('Wrong key or corrupted metadata.');
    } finally {
      sodium.memzero(itemKey);
    }
  }

  const password = typeof passwordOrKey === 'string' ? passwordOrKey : passwordOrKey?.password;
  const headerLen = META_HEADER.length;
  const saltLen = sodium.crypto_pwhash_SALTBYTES;
  const minLen = headerLen + saltLen + nonceLen + sodium.crypto_aead_xchacha20poly1305_ietf_ABYTES;

  if (data.length < minLen || magic !== LEGACY_META_MAGIC_V1) {
    throw new Error('This file is not valid Subern encrypted metadata.');
  }

  let offset = headerLen;
  const salt = data.slice(offset, offset + saltLen);
  offset += saltLen;
  const nonce = data.slice(offset, offset + nonceLen);
  offset += nonceLen;
  const ciphertext = data.slice(offset);

  const saltHex = keyCache ? sodium.to_hex(salt) : null;
  let key = saltHex && keyCache.has(saltHex) ? keyCache.get(saltHex) : null;
  const fromCache = Boolean(key);
  if (!key) {
    key = await deriveKey(password, salt);
    if (keyCache) keyCache.set(saltHex, key);
  }

  let plaintext;
  try {
    plaintext = sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(
      null,
      ciphertext,
      META_HEADER,
      nonce,
      key
    );
  } catch {
    if (!fromCache && !keyCache) sodium.memzero(key);
    if (keyCache && !fromCache) {
      sodium.memzero(key);
      keyCache.delete(saltHex);
    }
    throw new Error('Wrong password or corrupted metadata.');
  }

  if (!keyCache) sodium.memzero(key);
  const json = new TextDecoder().decode(plaintext);
  sodium.memzero(plaintext);
  return JSON.parse(json);
}

/**
 * Encrypt raw Uint8Array bytes directly with a 32-byte key (XChaCha20-Poly1305).
 * Used for the encrypted thumbnail cache (fast, no Argon2id per item).
 */
export async function encryptWithKey(plainBytes, key) {
  await sodium.ready;
  const nonce = sodium.randombytes_buf(sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES);
  const cipher = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
    plainBytes,
    null,
    null,
    nonce,
    key
  );
  const out = new Uint8Array(nonce.length + cipher.length);
  out.set(nonce, 0);
  out.set(cipher, nonce.length);
  return out;
}

/**
 * Decrypt bytes encrypted by `encryptWithKey`.
 */
export async function decryptWithKey(encryptedBytes, key) {
  await sodium.ready;
  const nonceLen = sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES;
  if (encryptedBytes.length <= nonceLen + sodium.crypto_aead_xchacha20poly1305_ietf_ABYTES) {
    throw new Error('Corrupted cache entry.');
  }
  const nonce = encryptedBytes.slice(0, nonceLen);
  const cipher = encryptedBytes.slice(nonceLen);
  return sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(null, cipher, null, nonce, key);
}
