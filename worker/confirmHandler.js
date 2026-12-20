import { selectOriginalsToDelete, DEFAULT_RECENT_CAP_BYTES } from './retentionPolicy.js';

/**
 * Verify a Host's signed "confirmed" message using libsodium.
 * Keeps the confirmed original in R2 for 30 days / up to `capBytes` (default 5 GB),
 * deleting only expired or oldest over-cap confirmed originals while keeping previews.
 */
export async function handleHostConfirmation({
  payload,
  signature,
  deviceId,
  pairedDevices,
  itemRecord,
  allItems = [],
  capBytes = DEFAULT_RECENT_CAP_BYTES,
  nowMs = Date.now(),
  bucket,
  sodium,
}) {
  await sodium.ready;

  const device = (pairedDevices || []).find((d) => d.id === deviceId);
  if (!device || device.revoked || !device.signPublicKeyB64) {
    return { ok: false, status: 403, error: 'Device is not paired or has been revoked.' };
  }

  let parsed;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return { ok: false, status: 400, error: 'Invalid confirmation payload.' };
  }

  if (parsed.action !== 'confirmed' || parsed.itemId !== itemRecord?.id) {
    return { ok: false, status: 400, error: 'Payload does not confirm this item.' };
  }

  if (!itemRecord.encryptedSha256 || parsed.encryptedSha256 !== itemRecord.encryptedSha256) {
    return { ok: false, status: 400, error: 'SHA-256 hash mismatch. Original kept in R2.' };
  }

  let sigValid = false;
  try {
    sigValid = sodium.crypto_sign_verify_detached(
      sodium.from_base64(signature),
      new TextEncoder().encode(payload),
      sodium.from_base64(device.signPublicKeyB64)
    );
  } catch {
    sigValid = false;
  }

  if (!sigValid) {
    return { ok: false, status: 403, error: 'Invalid device signature. Original kept in R2.' };
  }

  // Mark confirmed on Host; retain in R2 for 30 days / up to capBytes
  itemRecord.confirmedOnHost = true;
  itemRecord.confirmedAt = nowMs;
  itemRecord.status = 'vault and host';

  const pool = allItems.some((i) => i.id === itemRecord.id)
    ? allItems.map((i) => (i.id === itemRecord.id ? itemRecord : i))
    : [...allItems, itemRecord];

  const { toDelete, remainingBytes } = selectOriginalsToDelete(pool, { capBytes, nowMs });
  const deletedKeys = [];
  for (const expired of toDelete) {
    if (expired.r2Key) {
      await bucket.delete(expired.r2Key);
      deletedKeys.push(expired.r2Key);
      expired.r2Key = null;
      expired.status = 'host only';
      if (expired.id === itemRecord.id) {
        itemRecord.r2Key = null;
        itemRecord.status = 'host only';
      }
    }
  }

  return {
    ok: true,
    status: 200,
    deletedKeys,
    keptPreviewKey: itemRecord.r2ThumbKey || null,
    newStatus: itemRecord.status,
    remainingBytes,
  };
}
