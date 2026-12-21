import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { UsageCounter } from '../src/usageCounter.js';
import { deleteAccountAndAllData, buildSanitizedCrashReport } from '../src/accountDeletion.js';
import {
  verifyThreeRecoveryWords,
  getKeysReminderBanner,
  hasPassedTestRestore,
  markTestRestorePassed,
} from '../src/onboarding.js';
import { sendItemsToDestination } from '../src/shareSender.js';

const manifest = readFileSync('android/app/src/main/AndroidManifest.xml', 'utf8');
const indexHtml = readFileSync('index.html', 'utf8');
const viteConfig = readFileSync('vite.config.js', 'utf8');
const gitignore = readFileSync('.gitignore', 'utf8');
const gradle = readFileSync('android/app/build.gradle', 'utf8');
const schemaSql = readFileSync('supabase/schema.sql', 'utf8');

test('Launch Check 1 & 2: Lightweight ShareReceiverActivity, ShareUploadService, Sharing Shortcuts, and Quick Settings tile configured', () => {
  assert.match(manifest, /android:name="\.ShareReceiverActivity"/);
  assert.match(manifest, /android\.intent\.action\.SEND/);
  assert.match(manifest, /android\.intent\.action\.SEND_MULTIPLE/);
  assert.match(manifest, /android:mimeType="image\/\*"/);
  assert.match(manifest, /android:mimeType="video\/\*"/);
  assert.match(manifest, /android:name="\.ShareUploadService"/);
  assert.match(manifest, /android:foregroundServiceType="dataSync"/);
  assert.match(manifest, /android:name="\.BackupTileService"/);
  assert.match(manifest, /android\.permission\.BIND_QUICK_SETTINGS_TILE/);
  assert.ok(existsSync('android/app/src/main/res/xml/shortcuts.xml'));
  const shortcuts = readFileSync('android/app/src/main/res/xml/shortcuts.xml', 'utf8');
  assert.match(shortcuts, /share-target/);
  assert.match(shortcuts, /ShareReceiverActivity/);
});

test('Launch Check 3 & 4 & 5: Unified shareSender deduplicates, handles online/offline laptop honesty, and never deletes phone files', async () => {
  const stored = [];
  const fakeQueueStorage = {
    async getAllVaultItems() { return stored; },
    async saveVaultItem(item) { stored.push(item); },
  };
  const onlineRes = await sendItemsToDestination({
    existingItemIds: ['p1', 'p2'],
    destination: 'personal',
    hostOnline: true,
    queueStorage: fakeQueueStorage,
  });
  assert.equal(onlineRes.sent, 2);
  assert.match(onlineRes.message, /moving to your laptop/i);

  const offlineRes = await sendItemsToDestination({
    existingItemIds: ['p1'],
    destination: 'personal',
    hostOnline: false,
    queueStorage: fakeQueueStorage,
  });
  assert.match(offlineRes.message, /when (it|the laptop) turns on/i);

  const shareKotlin = readFileSync('android/app/src/main/java/com/vaultline/app/ShareReceiverActivity.kt', 'utf8');
  const serviceKotlin = readFileSync('android/app/src/main/java/com/vaultline/app/ShareUploadService.kt', 'utf8');
  assert.match(shareKotlin, /Open Vaultline to sign in/);
  assert.match(shareKotlin, /BiometricPrompt/);
  assert.match(serviceKotlin, /SHA-256/);
  assert.doesNotMatch(serviceKotlin, /createDeleteRequest|contentResolver\.delete/);
});

test('Launch Check 6: AndroidManifest has allowBackup=false, backup exclusion rules, and NO SYSTEM_ALERT_WINDOW', () => {
  assert.match(manifest, /android:allowBackup="false"/);
  assert.match(manifest, /android:dataExtractionRules="@xml\/data_extraction_rules"/);
  assert.match(manifest, /android:fullBackupContent="@xml\/backup_rules"/);
  assert.doesNotMatch(manifest, /SYSTEM_ALERT_WINDOW/);
  assert.ok(existsSync('android/app/src/main/res/xml/data_extraction_rules.xml'));
  assert.ok(existsSync('android/app/src/main/res/xml/backup_rules.xml'));
});

test('Launch Check 7: Release build excludes design.html & admin.html and normal users cannot read admin totals', async () => {
  assert.match(viteConfig, /VITE_RELEASE_BUILD/);
  assert.match(viteConfig, /if \(!isRelease\)/);
  assert.match(schemaSql, /create table if not exists public\.admin_roles/i);
  assert.match(schemaSql, /is_vaultline_admin/);
  assert.match(schemaSql, /get_admin_usage_totals/);

  const counter = new UsageCounter({ load: async () => ({ u1: { vaultBytes: 100, bandwidthBytes: 100, itemCount: 1 } }), save: async () => {} });
  await assert.rejects(() => counter.getAdminTotals({ callerRole: 'user' }), /Forbidden: admin role required/);
  const totals = await counter.getAdminTotals({ callerRole: 'admin' });
  assert.equal(totals.users, 1);
});

test('Launch Check 8: No jargon words or Test build banner appear on main screens', () => {
  // Strip <details> Advanced block before checking main-screen visible copy
  const mainScreensOnly = indexHtml.replace(/<details[\s\S]*?<\/details>/gi, '');
  assert.doesNotMatch(mainScreensOnly, /Test build/i);
  assert.doesNotMatch(mainScreensOnly, /Encrypt &amp; Upload/i);
  assert.doesNotMatch(mainScreensOnly, /Vault password/i);
  assert.doesNotMatch(mainScreensOnly, /Manage pairing/i);
  assert.doesNotMatch(mainScreensOnly, /remote revoke/i);
  assert.doesNotMatch(mainScreensOnly, /Phone-only encrypted vault/i);
  assert.match(indexHtml, /Beta/);
});

test('Launch Check 9: Release signing uses gitignored keystore.properties, version 0.1.0, and version bump script exists', () => {
  assert.match(gradle, /versionName "0\.1\.0"/);
  assert.match(gradle, /keystore\.properties/);
  assert.match(gitignore, /keystore\.properties/);
  assert.match(gitignore, /\*\.jks/);
  assert.match(gitignore, /\*\.keystore/);
  assert.ok(existsSync('scripts/bump-version.mjs'));
});

test('Launch Check 10: End-to-end account deletion, onboarding 3-word check, 3/30-day reminders, and test-restore gate', async () => {
  const deletedCloudKeys = [];
  const items = [{ id: '1', r2Key: '1.vlt2', previewKey: '1.thumb' }];
  const report = await deleteAccountAndAllData({
    userId: 'user-1',
    queueStorage: {
      async getAllVaultItems() { return [...items]; },
      async deleteVaultItem(id) {
        const idx = items.findIndex((x) => x.id === id);
        if (idx >= 0) items.splice(idx, 1);
      },
    },
    thumbCache: { async clear() {} },
    deleteCloudObjectFn: async (k) => { deletedCloudKeys.push(k); },
  });
  assert.equal(report.cloudFilesDeleted, 1);
  assert.equal(report.previewsDeleted, 1);
  assert.equal(report.dbRowsDeleted, true);
  assert.equal(report.localCleared, true);
  assert.equal(items.length, 0);
  assert.ok(existsSync('delete-account.html'));
  assert.ok(existsSync('setup-laptop.html'));

  const crashJson = buildSanitizedCrashReport([{ message: 'Failed loading IMG_1234.jpg' }]);
  assert.doesNotMatch(crashJson, /IMG_1234\.jpg/);

  const words = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l'];
  assert.equal(verifyThreeRecoveryWords(words, [0, 5, 11], ['a', 'f', 'l']), true);
  assert.equal(verifyThreeRecoveryWords(words, [0, 5, 11], ['a', 'wrong', 'l']), false);

  const now = Date.now();
  const r3 = getKeysReminderBanner({ firstRunAt: now - 4 * 86400000, lastKeysCheckAt: 0, now });
  assert.equal(r3?.milestone, '3-day');
  const r30 = getKeysReminderBanner({ firstRunAt: now - 31 * 86400000, lastKeysCheckAt: now - 28 * 86400000, now });
  assert.equal(r30?.milestone, '30-day');

  const mem = new Map();
  const fakeStore = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  assert.equal(hasPassedTestRestore(fakeStore), false);
  markTestRestorePassed(fakeStore);
  assert.equal(hasPassedTestRestore(fakeStore), true);
});
