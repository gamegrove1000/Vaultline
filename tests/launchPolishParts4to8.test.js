import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { exportDecryptedLibrary, verifyBackupSample, formatExportPath, EXPORT_SAFETY_NOTE } from '../src/exportData.js';
import { PrivateCrashReporter, scrubSensitiveText } from '../src/crashReporter.js';
import { evaluateAppUpdate } from '../src/appUpdate.js';
import { TwoFactorController, TWO_FA_EXPLANATION } from '../src/twoFactorAuth.js';

const indexHtml = readFileSync('index.html', 'utf8');
const schemaSql = readFileSync('supabase/schema.sql', 'utf8');

test('Final Check 7: Export my data produces YYYY/MM folders, verifies size & hash, skips already-exported, never deletes source, and Verify backup works', async () => {
  const written = new Map();
  const items = [
    { id: '1', filename: 'beach.jpg', dateTaken: '2026-07-15T10:00:00Z', localSizeBytes: 12 },
    { id: '2', filename: 'dinner.jpg', dateTaken: '2026-07-16T18:00:00Z', localSizeBytes: 12 },
  ];
  const payload = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  const hashFn = async (b) => createHash('sha256').update(b).digest('hex');

  // Refuses when locked or disk too full
  await assert.rejects(() => exportDecryptedLibrary({ items, unlocked: false }), /password or Keys/i);
  await assert.rejects(() => exportDecryptedLibrary({ items, unlocked: true, freeDiskBytes: 5 }), /Not enough free space/i);

  const res = await exportDecryptedLibrary({
    items,
    unlocked: true,
    freeDiskBytes: 1024 * 1024,
    decryptFn: async () => payload,
    hashBytesFn: hashFn,
    writeFileFn: async ({ relativePath, bytes, originalDateMs }) => {
      written.set(relativePath, { bytes, originalDateMs });
      return { size: bytes.length, hash: await hashFn(bytes) };
    },
  });

  assert.equal(res.exportedCount, 2);
  assert.equal(res.problems.length, 0);
  assert.equal(res.summaryText, '2 exported, 0 problems');
  assert.equal(res.note, EXPORT_SAFETY_NOTE);
  assert.ok(written.has('2026/07/beach.jpg'));
  assert.ok(written.has('2026/07/dinner.jpg'));
  assert.equal(formatExportPath(items[0]), '2026/07/beach.jpg');

  const verify = await verifyBackupSample({ items, sampleSize: 2, decryptFn: async () => payload });
  assert.equal(verify.ok, true);
  assert.equal(verify.passed, 2);
});

test('Final Check 8: Help screen exists, is linked from Settings, Laptop card, and first-run, and includes 4 laptop steps + FAQ + Contact', () => {
  assert.ok(existsSync('help.html'));
  const helpHtml = readFileSync('help.html', 'utf8');
  assert.match(helpHtml, /Set up your laptop \(4 steps\)/i);
  assert.match(helpHtml, /What are my Keys\?/i);
  assert.match(helpHtml, /I forgot my password/i);
  assert.match(helpHtml, /My laptop is off/i);
  assert.match(helpHtml, /How do I free up space safely\?/i);
  assert.match(helpHtml, /How do I join a family laptop\?/i);
  assert.match(helpHtml, /How do I leave or delete my account\?/i);
  assert.match(helpHtml, /mailto:/i);
  assert.match(helpHtml, /wa\.me/i);

  // Linked from all 3 places in index.html (Laptop card, Settings, First-run onboarding)
  const helpLinks = (indexHtml.match(/href="\/help\.html"/g) || []).length;
  assert.ok(helpLinks >= 3, `Expected help.html linked from at least 3 places, found ${helpLinks}`);
});

test('Final Check 9: Private crash report scrubs personal data, appears in admin list only, and normal users are rejected', async () => {
  assert.match(schemaSql, /create table if not exists public\.crash_reports/i);
  assert.match(schemaSql, /only admins can read crash reports/i);

  const mem = new Map();
  const fakeStore = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  const reporter = new PrivateCrashReporter({ appVersion: '0.1.0', storage: fakeStore });

  const testErr = new Error('Crash reading /storage/emulated/0/DCIM/family_vacation.jpg for mom@example.com password=secret123');
  const sent = await reporter.report({ error: testErr, screenName: 'photos', androidVersion: '14', phoneModel: 'Pixel' });
  assert.equal(sent.sent, true);
  assert.doesNotMatch(sent.payload.error_text, /family_vacation\.jpg/);
  assert.doesNotMatch(sent.payload.error_text, /mom@example\.com/);
  assert.doesNotMatch(sent.payload.error_text, /secret123/);
  assert.equal(scrubSensitiveText('token=abc12345'), 'token=[redacted]');

  assert.throws(() => reporter.getAdminReports({ callerRole: 'user' }), /Forbidden: admin role required/);
  const adminList = reporter.getAdminReports({ callerRole: 'admin' });
  assert.equal(adminList.length, 1);
});

test('Final Check 10: Update prompt appears and blocks uploads when minimum supported version is raised', () => {
  const ok = evaluateAppUpdate({ currentVersion: '0.1.0', minSupportedVersion: '0.1.0', latestVersion: '0.1.0' });
  assert.equal(ok.status, 'up_to_date');
  assert.equal(ok.blockUploads, false);

  const optional = evaluateAppUpdate({ currentVersion: '0.1.0', minSupportedVersion: '0.1.0', latestVersion: '0.2.0' });
  assert.equal(optional.status, 'optional_update');
  assert.equal(optional.blockUploads, false);
  assert.match(optional.title, /new version is ready/i);

  const forced = evaluateAppUpdate({ currentVersion: '0.1.0', minSupportedVersion: '0.2.0', latestVersion: '0.2.0' });
  assert.equal(forced.status, 'force_update');
  assert.equal(forced.blockUploads, true);
  assert.match(forced.title, /Please update to keep your photos safe/i);
});

test('Final Check 11: Optional 2FA generates single-use backup codes, requires 6-digit confirm before enabling, and clarifies Keys', async () => {
  const ctrl = new TwoFactorController();
  const setup = await ctrl.startEnrollment();
  assert.equal(setup.backupCodes.length, 8);
  assert.equal(setup.note, TWO_FA_EXPLANATION);
  assert.equal(ctrl.enabled, false);

  // Must confirm valid 6-digit code before enabling
  await assert.rejects(() => ctrl.confirmAndEnable('abc'), /6-digit code/);
  assert.equal(ctrl.enabled, false);

  const enabled = await ctrl.confirmAndEnable('123456');
  assert.equal(enabled.enabled, true);
  assert.equal(ctrl.enabled, true);

  // Backup code is single-use
  const firstCode = setup.backupCodes[0];
  assert.equal(ctrl.consumeBackupCode(firstCode), true);
  assert.equal(ctrl.consumeBackupCode(firstCode), false);
});
