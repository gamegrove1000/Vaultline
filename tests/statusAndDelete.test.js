import test from 'node:test';
import assert from 'node:assert/strict';
import sodium from 'libsodium-wrappers-sumo';
import { ITEM_STATUSES, getStatusBadge } from '../src/itemStatus.js';
import { handleHostConfirmation } from '../worker/confirmHandler.js';

test('item statuses and badges cover uploading, vault only, vault and host, and host only', () => {
  assert.equal(getStatusBadge(ITEM_STATUSES.UPLOADING), '⬆️ uploading');
  assert.equal(getStatusBadge(ITEM_STATUSES.VAULT_ONLY), '☁️ vault only');
  assert.equal(getStatusBadge(ITEM_STATUSES.VAULT_AND_HOST), '☁️💻 vault and host');
  assert.equal(getStatusBadge(ITEM_STATUSES.HOST_ONLY), '💻 host only');
});

test('Worker deletes R2 original only on valid paired-device signature and matching hash, keeping preview', async () => {
  await sodium.ready;
  const kp = sodium.crypto_sign_keypair();
  const signPublicKeyB64 = sodium.to_base64(kp.publicKey);

  const pairedDevices = [{ id: 'host-1', type: 'host', revoked: false, signPublicKeyB64 }];
  const deletedKeys = [];
  const bucket = {
    async delete(key) {
      deletedKeys.push(key);
    },
  };

  const itemRecord = {
    id: 'item-1',
    encryptedSha256: 'abc123',
    r2Key: 'item-1.vlt2',
    r2ThumbKey: 'item-1.thumb.vlt2',
  };

  const payload = JSON.stringify({
    action: 'confirmed',
    itemId: 'item-1',
    encryptedSha256: 'abc123',
  });
  const signature = sodium.to_base64(
    sodium.crypto_sign_detached(new TextEncoder().encode(payload), kp.privateKey)
  );

  // 1. Mismatched hash -> never deletes
  const badHash = await handleHostConfirmation({
    payload: JSON.stringify({ action: 'confirmed', itemId: 'item-1', encryptedSha256: 'wrong' }),
    signature,
    deviceId: 'host-1',
    pairedDevices,
    itemRecord,
    bucket,
    sodium,
  });
  assert.equal(badHash.ok, false);
  assert.equal(deletedKeys.length, 0);

  // 2. Bad signature -> never deletes
  const badSig = await handleHostConfirmation({
    payload,
    signature: sodium.to_base64(new Uint8Array(64)),
    deviceId: 'host-1',
    pairedDevices,
    itemRecord,
    bucket,
    sodium,
  });
  assert.equal(badSig.ok, false);
  assert.equal(deletedKeys.length, 0);

  // 3. Revoked device -> never deletes
  const revokedRes = await handleHostConfirmation({
    payload,
    signature,
    deviceId: 'host-1',
    pairedDevices: [{ id: 'host-1', type: 'host', revoked: true, signPublicKeyB64 }],
    itemRecord,
    bucket,
    sodium,
  });
  assert.equal(revokedRes.ok, false);
  assert.equal(deletedKeys.length, 0);

  // 4. Valid paired device + valid signature + matching hash -> keeps within 30d/cap as 'vault and host'
  const okKeep = await handleHostConfirmation({
    payload,
    signature,
    deviceId: 'host-1',
    pairedDevices,
    itemRecord: { ...itemRecord, sizeBytes: 1000 },
    bucket,
    sodium,
  });
  assert.equal(okKeep.ok, true);
  assert.deepEqual(deletedKeys, []);
  assert.equal(okKeep.newStatus, 'vault and host');

  // 5. When capBytes is exceeded, deletes oldest confirmed original only, keeping preview
  const okCap = await handleHostConfirmation({
    payload,
    signature,
    deviceId: 'host-1',
    pairedDevices,
    itemRecord: { ...itemRecord, sizeBytes: 1000 },
    capBytes: 500,
    bucket,
    sodium,
  });
  assert.equal(okCap.ok, true);
  assert.deepEqual(deletedKeys, ['item-1.vlt2']);
  assert.equal(okCap.keptPreviewKey, 'item-1.thumb.vlt2');
  assert.equal(okCap.newStatus, 'host only');
});
