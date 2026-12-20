const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { syncVaultItems } = require('../syncEngine.js');

async function getSodium() {
  const mod = await import('libsodium-wrappers-sumo');
  const sodium = mod.default;
  await sodium.ready;
  return sodium;
}

test('syncVaultItems downloads, verifies SHA-256, saves to YYYY/MM, and sends signed confirmed', async () => {
  const sodium = await getSodium();
  const { publicKey, privateKey } = sodium.crypto_sign_keypair();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vaultline-host-'));

  const encryptedBytes = new Uint8Array([86, 76, 84, 50, 1, 2, 3, 4, 5]);
  const expectedSha = sodium.to_hex(sodium.crypto_hash_sha256(encryptedBytes));

  const confirmations = [];
  const { results, errors } = await syncVaultItems({
    items: [
      {
        id: 'item-1',
        filename: 'beach.jpg',
        dateTaken: '2024-07-15T10:00:00.000Z',
        encryptedSha256: expectedSha,
      },
    ],
    storageFolder: tmpDir,
    hostDeviceId: 'host-1',
    signPrivateKey: privateKey,
    downloadEncryptedFile: async () => encryptedBytes,
    confirmWithVault: async (msg) => {
      confirmations.push(msg);
    },
  });

  assert.equal(errors.length, 0);
  assert.equal(results[0].status, 'Confirmed (Verified on disk)');

  const expectedPath = path.join(tmpDir, '2024', '07', 'item-1_beach.jpg.vlt2');
  assert.equal(fs.existsSync(expectedPath), true);

  assert.equal(confirmations.length, 1);
  const parsed = JSON.parse(confirmations[0].payload);
  assert.equal(parsed.action, 'confirmed');
  assert.equal(parsed.itemId, 'item-1');

  const sigValid = sodium.crypto_sign_verify_detached(
    sodium.from_base64(confirmations[0].signature),
    new TextEncoder().encode(confirmations[0].payload),
    publicKey
  );
  assert.equal(sigValid, true);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('syncVaultItems retries on SHA-256 mismatch, logs error, and never marks confirmed', async () => {
  const sodium = await getSodium();
  const { privateKey } = sodium.crypto_sign_keypair();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vaultline-host-bad-'));

  let attempts = 0;
  const confirmations = [];

  const { results, errors } = await syncVaultItems({
    items: [
      {
        id: 'item-bad',
        filename: 'corrupt.jpg',
        dateTaken: '2025-02-01T10:00:00.000Z',
        encryptedSha256: '0000000000000000000000000000000000000000000000000000000000000000',
      },
    ],
    storageFolder: tmpDir,
    hostDeviceId: 'host-1',
    signPrivateKey: privateKey,
    maxRetries: 3,
    downloadEncryptedFile: async () => {
      attempts++;
      return new Uint8Array([9, 9, 9]);
    },
    confirmWithVault: async (msg) => {
      confirmations.push(msg);
    },
  });

  assert.equal(attempts, 3);
  assert.equal(errors.length, 3);
  assert.equal(confirmations.length, 0);
  assert.ok(results[0].status.startsWith('Failed:'));
  assert.equal(
    fs.existsSync(path.join(tmpDir, '2025', '02', 'item-bad_corrupt.jpg.vlt2')),
    false
  );

  fs.rmSync(tmpDir, { recursive: true, force: true });
});
