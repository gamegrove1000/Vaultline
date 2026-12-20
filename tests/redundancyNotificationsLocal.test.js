import test from 'node:test';
import assert from 'node:assert/strict';
import sodium from 'libsodium-wrappers-sumo';
import { NotificationCenter, THREE_DAYS_MS } from '../src/notifications.js';
import { isRedundantSafe, runReplicationAndRepair } from '../src/redundancy.js';
import { getFreeUpSpaceCandidates } from '../src/restoreAndFreeSpace.js';
import { ITEM_STATUSES } from '../src/itemStatus.js';
import { discoverAndAuthenticateLocalHost, transferEncryptedWithFallback } from '../src/localTransfer.js';

test('NotificationCenter evaluates 3-day offline & 80% space, respects user toggles, and routes Android vs Web', async () => {
  let savedPrefs = null;
  const androidSent = [];
  const webSent = [];

  const nc = new NotificationCenter({
    storage: {
      async load() { return savedPrefs; },
      async save(p) { savedPrefs = p; },
    },
    isAndroidFn: () => false,
    webNoticeFn: (m) => webSent.push(m),
    androidPushFn: async (m) => androidSent.push(m),
  });

  // Disable vaultSpace80
  await nc.setPref('vaultSpace80', false);
  const now = 1_700_000_000_000;
  const alerts = await nc.evaluateSystemAlerts({
    hosts: [{ id: 'h1', name: 'Studio PC', revoked: false, lastSeen: new Date(now - THREE_DAYS_MS - 1000).toISOString() }],
    usedBytes: 90,
    capBytes: 100,
    nowMs: now,
  });

  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].type, 'hostOffline3Days');
  assert.equal(webSent.length, 1);

  // Android push routing
  const ncAndroid = new NotificationCenter({
    storage: { async load() { return { backupFinished: true }; }, async save() {} },
    isAndroidFn: () => true,
    androidPushFn: async (m) => androidSent.push(m),
  });
  await ncAndroid.notify('backupFinished', 'Backup finished.');
  assert.equal(androidSent.length, 1);
});

test('Multi-host redundancy rule, Free Up Space enforcement, auto-replication, and repair job', async () => {
  // 1 Host only (not in vault) -> NOT safe, blocked from Free Up Space
  const singleHostOnly = {
    id: 'p1',
    sha256: 's1',
    hasLocalPhoneCopy: true,
    storageStatus: ITEM_STATUSES.HOST_ONLY,
    hostIds: ['h1'],
    inVault: false,
  };
  // 2 Hosts -> SAFE
  const twoHosts = {
    id: 'p2',
    sha256: 's2',
    hasLocalPhoneCopy: true,
    storageStatus: ITEM_STATUSES.HOST_ONLY,
    hostIds: ['h1', 'h2'],
    inVault: false,
  };
  assert.equal(isRedundantSafe(singleHostOnly), false);
  assert.equal(isRedundantSafe(twoHosts), true);
  assert.deepEqual(
    getFreeUpSpaceCandidates([singleHostOnly, twoHosts]).map((p) => p.id),
    ['p2']
  );

  // Repair corrupt copy on h2 and replicate p1 to h2
  const hosts = [
    { id: 'h1', revoked: false },
    { id: 'h2', revoked: false },
  ];
  const items = [
    { id: 'p1', hostIds: ['h1'], corruptHostIds: [] },
    { id: 'p3', hostIds: ['h1', 'h2'], corruptHostIds: ['h2'] },
  ];
  const copied = [];
  await runReplicationAndRepair({
    items,
    hosts,
    copyBetweenHostsFn: async (t) => copied.push(t),
  });

  assert.equal(copied.some((t) => t.type === 'replicate' && t.itemId === 'p1' && t.toHostId === 'h2'), true);
  assert.equal(copied.some((t) => t.type === 'repair' && t.itemId === 'p3' && t.toHostId === 'h2'), true);
  assert.deepEqual(items[0].hostIds, ['h1', 'h2']);
  assert.deepEqual(items[1].corruptHostIds, []);
});

test('Local network discovery authenticates paired Host keys and falls back to cloud when offline', async () => {
  await sodium.ready;
  const kp = sodium.crypto_sign_keypair();
  const fakeKp = sodium.crypto_sign_keypair();
  const pairedHosts = [{ id: 'h1', revoked: false, signPublicKeyB64: sodium.to_base64(kp.publicKey) }];

  // Forged signature rejected
  const forged = await discoverAndAuthenticateLocalHost({
    pairedHosts,
    probeLocalFn: async (_host, challenge) => ({
      reachable: true,
      address: '192.168.1.50',
      signature: sodium.to_base64(sodium.crypto_sign_detached(new TextEncoder().encode(challenge), fakeKp.privateKey)),
    }),
  });
  assert.equal(forged, null);

  // Valid paired Host authenticated -> Direct transfer
  const authed = await discoverAndAuthenticateLocalHost({
    pairedHosts,
    probeLocalFn: async (_host, challenge) => ({
      reachable: true,
      address: '192.168.1.50',
      signature: sodium.to_base64(sodium.crypto_sign_detached(new TextEncoder().encode(challenge), kp.privateKey)),
    }),
  });
  assert.equal(authed.address, '192.168.1.50');

  const modes = [];
  const resDirect = await transferEncryptedWithFallback({
    encryptedBlob: new Blob([new Uint8Array([1, 2])]),
    sha256: 'abc',
    localHost: authed,
    directUploadFn: async () => {},
    cloudUploadFn: async () => {},
    onModeChange: (m) => modes.push(m),
  });
  assert.equal(resDirect.mode, 'direct');

  // Offline / not on same Wi-Fi -> automatic cloud fallback
  const resCloud = await transferEncryptedWithFallback({
    encryptedBlob: new Blob([new Uint8Array([1, 2])]),
    sha256: 'abc',
    localHost: null,
    directUploadFn: async () => {},
    cloudUploadFn: async () => {},
    onModeChange: (m) => modes.push(m),
  });
  assert.equal(resCloud.mode, 'cloud');
  assert.deepEqual(modes, ['direct', 'cloud']);
});
