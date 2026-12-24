import sodium from 'libsodium-wrappers-sumo';
import { encryptWithKey, decryptWithKey, wrapMasterKey, unwrapMasterKey } from './crypto.js';
import { getAppBaseUrl } from './config.js';

/**
 * Create an encrypted share link where the share key lives ONLY in the URL `#key=...` fragment
 * so the server never sees it.
 */
export async function createEncryptedShare({
  items,
  albumName = null,
  expiresAt = null,
  password = '',
  viewOnly = false,
  baseUrl = getAppBaseUrl() ? `${getAppBaseUrl()}/share.html` : '/share.html',
}) {
  await sodium.ready;
  const shareKey = sodium.randombytes_buf(32);
  const shareId = sodium.to_hex(sodium.randombytes_buf(8));

  const encryptedItems = [];
  for (const item of items) {
    const plainBytes = new Uint8Array(await item.blob.arrayBuffer());
    const encBytes = await encryptWithKey(plainBytes, shareKey);
    const metaBytes = new TextEncoder().encode(
      JSON.stringify({ filename: item.filename, mimeType: item.mimeType || 'image/jpeg', dateTaken: item.dateTaken || null })
    );
    const encMeta = await encryptWithKey(metaBytes, shareKey);
    encryptedItems.push({
      encryptedBlobB64: sodium.to_base64(encBytes),
      encryptedMetaB64: sodium.to_base64(encMeta),
    });
  }

  let fragmentValue;
  let passwordProtected = false;
  if (password) {
    // Wrap the share key with the optional share password before placing in fragment
    fragmentValue = await wrapMasterKey(shareKey, password);
    passwordProtected = true;
  } else {
    fragmentValue = sodium.to_base64(shareKey, sodium.base64_variants.URLSAFE_NO_PADDING);
  }

  sodium.memzero(shareKey);

  const shareRecord = {
    id: shareId,
    albumName,
    expiresAt: expiresAt ? new Date(expiresAt).toISOString() : null,
    passwordProtected,
    viewOnly: Boolean(viewOnly),
    revoked: false,
    items: encryptedItems,
    createdAt: new Date().toISOString(),
  };

  const url = `${baseUrl}?id=${encodeURIComponent(shareId)}#key=${encodeURIComponent(fragmentValue)}`;
  return { shareRecord, url };
}

/**
 * Open and decrypt a shared record using the `#key=...` URL fragment (and optional password).
 */
export async function openEncryptedShare({
  shareRecord,
  fragmentKey,
  password = '',
  nowMs = Date.now(),
}) {
  if (!shareRecord || shareRecord.revoked) {
    throw new Error('This share link has been revoked.');
  }
  if (shareRecord.expiresAt && nowMs > new Date(shareRecord.expiresAt).getTime()) {
    throw new Error('This share link has expired.');
  }
  if (!fragmentKey) {
    throw new Error('Missing decryption key in URL fragment.');
  }

  await sodium.ready;
  let shareKey;
  if (shareRecord.passwordProtected) {
    if (!password) throw new Error('Password required to open this share.');
    shareKey = await unwrapMasterKey(fragmentKey, password);
  } else {
    shareKey = sodium.from_base64(fragmentKey, sodium.base64_variants.URLSAFE_NO_PADDING);
  }

  const decryptedItems = [];
  for (const entry of shareRecord.items) {
    const metaBytes = await decryptWithKey(sodium.from_base64(entry.encryptedMetaB64), shareKey);
    const meta = JSON.parse(new TextDecoder().decode(metaBytes));
    const fileBytes = await decryptWithKey(sodium.from_base64(entry.encryptedBlobB64), shareKey);
    decryptedItems.push({
      ...meta,
      blob: new Blob([fileBytes], { type: meta.mimeType }),
    });
  }

  sodium.memzero(shareKey);
  return {
    albumName: shareRecord.albumName,
    viewOnly: shareRecord.viewOnly,
    items: decryptedItems,
  };
}

/**
 * Shared family album key exchange between two accounts using public-key encryption.
 */
export async function sealAlbumKeyForMember(albumKey, memberPublicKeyB64) {
  await sodium.ready;
  const sealed = sodium.crypto_box_seal(albumKey, sodium.from_base64(memberPublicKeyB64));
  return sodium.to_base64(sealed);
}

export async function unsealAlbumKeyForMember(sealedB64, myPublicKeyB64, myPrivateKeyB64) {
  await sodium.ready;
  try {
    return sodium.crypto_box_seal_open(
      sodium.from_base64(sealedB64),
      sodium.from_base64(myPublicKeyB64),
      sodium.from_base64(myPrivateKeyB64)
    );
  } catch {
    throw new Error('Unable to unlock shared family album key.');
  }
}
