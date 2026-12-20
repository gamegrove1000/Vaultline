import test from 'node:test';
import assert from 'node:assert/strict';
import sodium from 'libsodium-wrappers-sumo';
import {
  generateDeviceKeypair,
  DevicePairingStore,
  unsealMasterKeyForDevice,
} from '../src/deviceCrypto.js';
import { generateRecoveryAndMasterKey } from '../src/crypto.js';

function createMemoryDeviceStorage() {
  let state = null;
  return {
    async load() {
      return state ? JSON.parse(JSON.stringify(state)) : null;
    },
    async save(next) {
      state = JSON.parse(JSON.stringify(next));
    },
  };
}

test('pairing transfers master key encrypted with new device public key and supports revoke', async () => {
  await sodium.ready;
  const storage = createMemoryDeviceStorage();
  const store = new DevicePairingStore(storage);

  const { masterKey } = await generateRecoveryAndMasterKey();
  const hostKeys = await generateDeviceKeypair();
  const phoneKeys = await generateDeviceKeypair();
  const attackerKeys = await generateDeviceKeypair();

  await store.registerOrTouchDevice({
    id: 'host-1',
    name: 'My Laptop',
    type: 'host',
    publicKeyB64: hostKeys.publicKeyB64,
  });

  // 1. Host creates pairing code
  const session = await store.createPairingSession('host-1');
  assert.equal(session.code.length, 6);

  // 2. New phone requests pairing with its own public key
  await store.submitPairingRequest(session.code, {
    id: 'phone-1',
    name: 'My Phone',
    type: 'phone',
    publicKeyB64: phoneKeys.publicKeyB64,
  });

  // 3. Host approves -> seals masterKey to phone's public key
  const approved = await store.approvePairingRequest(session.code, masterKey);
  assert.ok(approved.encryptedMasterKey);
  assert.notEqual(approved.encryptedMasterKey, sodium.to_base64(masterKey));

  // 4. Phone unseals masterKey using its private key
  const restored = await store.completePairing(
    session.code,
    phoneKeys.publicKeyB64,
    phoneKeys.privateKeyB64
  );
  assert.deepEqual(restored, masterKey);

  // 5. Wrong device keypair cannot unseal
  await assert.rejects(
    () =>
      unsealMasterKeyForDevice(
        approved.encryptedMasterKey,
        attackerKeys.publicKeyB64,
        attackerKeys.privateKeyB64
      ),
    { message: 'Failed to decrypt master key with this device keypair.' }
  );

  // 6. Revoke phone
  const devices = await store.revokeDevice('phone-1');
  const revokedPhone = devices.find((d) => d.id === 'phone-1');
  assert.equal(revokedPhone.revoked, true);
});
