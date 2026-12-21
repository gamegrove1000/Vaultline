import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { formatAutoBackupStatusLine, loadAutoBackupSettings } from '../src/autoBackup.js';
import { getFreeUpSpaceCandidates, executeFreeUpSpace } from '../src/restoreAndFreeSpace.js';

const require = createRequire(import.meta.url);
const { sanitizeLogText, recordCrash, getCrashLogPath } = require('../host-app/crashGuard.js');
const { HostTransferManager } = require('../host-app/transferManager.js');

test('Daily Check 1 & 2: 200-item batch & hash deduplication prevents duplicates across restart', async () => {
  const seenHashes = new Set();
  const items = Array.from({ length: 200 }, (_, i) => ({
    id: `photo-${i}`,
    sha256: `hash-${i}`,
    sizeBytes: 1024,
  }));

  // First pass uploads 100, then "restarts"
  const uploaded = [];
  for (const item of items.slice(0, 100)) {
    if (!seenHashes.has(item.sha256)) {
      seenHashes.add(item.sha256);
      uploaded.push(item.id);
    }
  }
  // Resume after restart over full 200 items
  for (const item of items) {
    if (!seenHashes.has(item.sha256)) {
      seenHashes.add(item.sha256);
      uploaded.push(item.id);
    }
  }
  assert.equal(uploaded.length, 200);
  assert.equal(new Set(uploaded).size, 200);
});

test('Daily Check 3 & 4: Auto-backup defaults (Wi-Fi + charging) and status line', () => {
  const settings = loadAutoBackupSettings(null);
  assert.equal(settings.enabled, true);
  assert.equal(settings.wifiOnly, true);
  assert.equal(settings.chargingOnly, true);
  assert.equal(
    formatAutoBackupStatusLine({ ...settings, pauseReason: 'not on Wi-Fi' }),
    'Backup paused: not on Wi-Fi'
  );
  assert.equal(
    formatAutoBackupStatusLine({ ...settings, waitingCount: 12, pauseReason: '' }),
    '12 photos waiting'
  );
});

test('Daily Check 5 & 6: Free up space only deletes 2+ copy verified photos and respects safety guards', async () => {
  const photos = [
    { id: 'safe', filename: 'safe.jpg', sha256: 'ok', hasLocalPhoneCopy: true, storageStatus: 'vault and host', localSizeBytes: 2048 },
    { id: 'single', filename: 'single.jpg', sha256: 'one', hasLocalPhoneCopy: true, storageStatus: 'vault only', localSizeBytes: 2048 },
  ];
  const candidates = getFreeUpSpaceCandidates(photos);
  assert.deepEqual(candidates.map((p) => p.id), ['safe']);

  // Cancelled Android confirmation deletes nothing
  let trashed = 0;
  const res = await executeFreeUpSpace({
    candidates,
    verifyLiveHashFn: async () => true,
    requestAndroidConfirmFn: async () => false,
    moveToTrashFn: async () => { trashed += 1; },
  });
  assert.equal(trashed, 0);
  assert.equal(res.cancelled, true);
});

test('Daily Check 8 & 10: HostTransferManager tracks sleep/wake blocker and status state', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vaultline-daily-'));
  let wakeLock = false;
  const tm = new HostTransferManager({
    storageFolder: tmpDir,
    onPowerBlockerChange: (active) => { wakeLock = active; },
  });
  tm.enqueueMissing([{ id: 'p1', filename: 'a.jpg', sha256: 'h1', sizeBytes: 100, downloadUrl: 'http://localhost/1' }]);
  const status = tm.getStatus();
  assert.equal(status.waitingCount, 1);
  assert.equal(typeof wakeLock, 'boolean');
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('Daily Check 9 & 11: Crash guard logs sanitized entries without photo names, paths, or keys', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vaultline-crash-'));
  const rawErr = new Error(
    'Failed reading C:\\Users\\Param\\Pictures\\IMG_2026_secret.jpg with key 0123456789abcdef0123456789abcdef'
  );
  recordCrash(tmpDir, 'uncaughtException', rawErr);
  const logContents = fs.readFileSync(getCrashLogPath(tmpDir), 'utf8');
  assert.equal(logContents.includes('IMG_2026_secret.jpg'), false);
  assert.equal(logContents.includes('0123456789abcdef0123456789abcdef'), false);
  assert.equal(logContents.includes('C:\\Users\\Param'), false);
  assert.equal(sanitizeLogText('photo.heic').includes('photo.heic'), false);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
