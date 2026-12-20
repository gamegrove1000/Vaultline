import sodium from 'libsodium-wrappers-sumo';
import { entropyToMnemonic, mnemonicToEntropy } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';

export const CHUNK_SIZE = 4 * 1024 * 1024; // 4 MB plaintext chunks

const MAGIC_HEADER = new TextEncoder().encode('VLT1'); // v1: single-shot XChaCha20-Poly1305
const STREAM_HEADER = new TextEncoder().encode('VLT2'); // v2: 4 MB chunked secretstream
const META_HEADER = new TextEncoder().encode('VLTM'); // 4-byte encrypted metadata header
const WRAP_HEADER = new TextEncoder().encode('VLTW'); // 4-byte wrapped master key header
const KEY_CHECK_PLAINTEXT = new TextEncoder().encode('VAULTLINE_KEY_OK');
const KEY_CHECK_AAD = new TextEncoder().encode('VLT_CHECK');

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
 * Output format (VLT2):
 *   [4B "VLT2" | 16B salt | 24B secretstream header | (4B uint32LE len + encrypted chunk)*]
 * Never loads the entire file into memory at once.
 */
export async function encryptFileStream(file, password, prederived = null, onChunk) {
  if (!file) throw new Error('Please pick a file first.');
  if (!prederived && !password) throw new Error('Please enter a password.');
  if (typeof onChunk !== 'function') throw new Error('onChunk callback is required.');

  await sodium.ready;

  const salt = prederived ? prederived.salt : sodium.randombytes_buf(sodium.crypto_pwhash_SALTBYTES);
  const key = prederived ? prederived.key : await deriveKey(password, salt);

  const mimeBytes = new TextEncoder().encode(file.type || 'application/octet-stream');
  if (mimeBytes.length > 255) {
    if (!prederived) sodium.memzero(key);
    throw new Error('Unsupported file type.');
  }

  let state;
  try {
    const init = sodium.crypto_secretstream_xchacha20poly1305_init_push(key);
    state = init.state;

    // Emit 44-byte file header: VLT2 + salt + secretstream header
    const fileHeader = new Uint8Array(
      STREAM_HEADER.length + salt.length + init.header.length
    );
    fileHeader.set(STREAM_HEADER, 0);
    fileHeader.set(salt, STREAM_HEADER.length);
    fileHeader.set(init.header, STREAM_HEADER.length + salt.length);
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

    return { originalSize: file.size, encryptedSize };
  } finally {
    if (!prederived) sodium.memzero(key);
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
    throw new Error('This file is not a valid Vaultline encrypted image.');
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
    throw new Error('This file is not a valid Vaultline encrypted file.');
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

/**
 * Decrypt an encrypted Blob (supports both VLT1 legacy and VLT2 4 MB chunked secretstream).
 */
export async function decryptImageBlob(blob, password, keyCache = null) {
  if (!blob) throw new Error('No encrypted file provided.');
  if (!password) throw new Error('Please enter a password.');

  await sodium.ready;

  if (blob.size < 4) {
    throw new Error('This file is not a valid Vaultline encrypted image.');
  }

  const magic = new TextDecoder().decode(new Uint8Array(await blob.slice(0, 4).arrayBuffer()));
  if (magic === 'VLT1') {
    return decryptV1Blob(blob, password, keyCache);
  }
  if (magic === 'VLT2') {
    return decryptV2Blob(blob, password, keyCache);
  }

  throw new Error('This file is not a valid Vaultline encrypted image.');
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
 * Encrypt photo metadata JSON into an encrypted metadata Blob using Argon2id + XChaCha20-Poly1305.
 * Output layout: [4B "VLTM" | 16B salt | 24B nonce | ciphertext]
 */
export async function encryptMetadata(metadata, password, prederived = null) {
  if (!metadata || typeof metadata !== 'object') throw new Error('Metadata is required.');
  if (!prederived && !password) throw new Error('Please enter a password.');

  await sodium.ready;

  const salt = prederived ? prederived.salt : sodium.randombytes_buf(sodium.crypto_pwhash_SALTBYTES);
  const nonce = sodium.randombytes_buf(sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES);
  const key = prederived ? prederived.key : await deriveKey(password, salt);

  const plaintext = new TextEncoder().encode(JSON.stringify(metadata));
  const ciphertext = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
    plaintext,
    META_HEADER,
    null,
    nonce,
    key
  );

  if (!prederived) sodium.memzero(key);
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
 * Decrypt an encrypted metadata Blob back into the metadata object.
 */
export async function decryptMetadata(blob, password, keyCache = null) {
  if (!blob) throw new Error('No encrypted metadata provided.');
  if (!password) throw new Error('Please enter a password.');

  await sodium.ready;

  const data = new Uint8Array(await blob.arrayBuffer());
  const headerLen = META_HEADER.length;
  const saltLen = sodium.crypto_pwhash_SALTBYTES;
  const nonceLen = sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES;
  const minLen = headerLen + saltLen + nonceLen + sodium.crypto_aead_xchacha20poly1305_ietf_ABYTES;

  if (data.length < minLen) {
    throw new Error('This file is not valid Vaultline encrypted metadata.');
  }
  for (let i = 0; i < headerLen; i++) {
    if (data[i] !== META_HEADER[i]) {
      throw new Error('This file is not valid Vaultline encrypted metadata.');
    }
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
