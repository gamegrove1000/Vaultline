import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sodium from 'libsodium-wrappers-sumo';
import { createRequire } from 'node:module';
import { InactivityAutoLock, SecurityAuditLog } from '../src/securityAuth.js';
import { getFilePreviewKind, filterFilesByFolder } from '../src/filesVault.js';
import { getOnThisDayMemories, detectTrips, getDailyHighlight } from '../src/memories.js';
import { IosBackupController } from '../src/iosBackup.js';

const require = createRequire(import.meta.url);
const { exportLibraryToPlainFolders, verifyHostBackup } = require('../host-app/exportTool.js');

test('Export my data decrypts Host VLT2 files to plain YYYY/MM folders and Verify backup passes', async () => {
  await sodium.ready;
  const masterKey = sodium.randombytes_buf(32);
  const hostDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vlt-exp-host-'));
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vlt-exp-out-'));

  const relPath = path.join('2023', '08', 'note.txt.vlt2');
  const fullHostPath = path.join(hostDir, relPath);
  fs.mkdirSync(path.dirname(fullHostPath), { recursive: true });

  const { state, header } = sodium.crypto_secretstream_xchacha20poly1305_init_push(masterKey);
  const plain = new TextEncoder().encode('hello plain export');
  const cipher = sodium.crypto_secretstream_xchacha20poly1305_push(
    state,
    plain,
    null,
    sodium.crypto_secretstream_xchacha20poly1305_TAG_FINAL
  );
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32LE(cipher.length, 0);
  const fileBuf = Buffer.concat([
    Buffer.from('VLT2'),
    Buffer.alloc(16),
    Buffer.from(header),
    lenBuf,
    Buffer.from(cipher),
  ]);
  fs.writeFileSync(fullHostPath, fileBuf);
  const sha = sodium.to_hex(sodium.crypto_hash_sha256(fileBuf));

  const records = [
    {
      id: 'r1',
      relativePath: relPath,
      filename: 'note.txt',
      dateTaken: '2023-08-14T09:00:00.000Z',
      encryptedSha256: sha,
    },
  ];

  const verifyRes = await verifyHostBackup({ records, hostFolder: hostDir });
  assert.equal(verifyRes.ok, true);
  assert.equal(verifyRes.validCount, 1);

  const exported = await exportLibraryToPlainFolders({
    records,
    hostFolder: hostDir,
    outputFolder: outDir,
    masterKey,
  });
  assert.equal(exported.length, 1);
  assert.equal(fs.readFileSync(exported[0], 'utf8'), 'hello plain export');

  fs.rmSync(hostDir, { recursive: true, force: true });
  fs.rmSync(outDir, { recursive: true, force: true });
});

test('InactivityAutoLock triggers lock after timeout and SecurityAuditLog records events', async () => {
  let locked = false;
  const locker = new InactivityAutoLock({ timeoutMs: 25, onLock: () => { locked = true; } });
  locker.reset();
  await new Promise((r) => setTimeout(r, 45));
  assert.equal(locked, true);

  let saved = null;
  const secLog = new SecurityAuditLog({
    async load() { return saved; },
    async save(v) { saved = v; },
  });
  await secLog.recordEvent({ type: 'login', deviceName: 'Pixel' });
  const events = await secLog.listEvents();
  assert.equal(events[0].type, 'login');
});

test('FilesVault detects PDF, text, audio, and filters folders', () => {
  assert.equal(getFilePreviewKind('application/pdf', 'doc.pdf'), 'pdf');
  assert.equal(getFilePreviewKind('text/plain', 'notes.txt'), 'text');
  assert.equal(getFilePreviewKind('audio/mpeg', 'voice.mp3'), 'audio');
  assert.equal(
    filterFilesByFolder([{ filename: 'a.pdf', folder: 'Tax' }, { filename: 'b.txt', folder: '' }], 'Tax').length,
    1
  );
});

test('Memories detects On This Day, GPS+date trips, and daily highlight', () => {
  const photos = [
    { id: '1', dateTaken: '2022-12-21T10:00:00.000Z', gps: { latitude: 35.6, longitude: 139.7 } },
    { id: '2', dateTaken: '2022-12-21T15:00:00.000Z', gps: { latitude: 35.61, longitude: 139.71 } },
    { id: '3', dateTaken: '2022-12-22T09:00:00.000Z', gps: { latitude: 35.62, longitude: 139.72 } },
  ];

  const onThisDay = getOnThisDayMemories(photos, new Date('2026-12-21T00:00:00.000Z'));
  assert.equal(onThisDay.length, 2);

  const trips = detectTrips(photos);
  assert.equal(trips.length, 1);
  assert.equal(trips[0].photos.length, 3);

  assert.ok(getDailyHighlight(photos, new Date('2026-12-21T00:00:00.000Z')));
});

test('IosBackupController runs Backup Now and opportunistic upload', async () => {
  let started = 0;
  const mockQueue = {
    hasPending: () => true,
    start: async () => { started++; },
    getStats: () => ({ done: 2, skipped: 0 }),
  };
  const ios = new IosBackupController({ queue: mockQueue });
  await ios.backupNow();
  await ios.runOpportunisticUpload();
  assert.equal(started, 2);
});
