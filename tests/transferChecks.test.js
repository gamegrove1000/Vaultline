import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import sodium from 'libsodium-wrappers-sumo';
import {
  requestTransferToLaptop,
  createSignedTransferCommand,
} from '../src/transferCommands.js';

const require = createRequire(import.meta.url);
const {
  HostTransferManager,
  verifySignedTransferCommand,
} = require('../host-app/transferManager.js');

async function sha256Hex(bytes) {
  await sodium.ready;
  return sodium.to_hex(sodium.crypto_hash_sha256(bytes));
}

test('Final Check 1: 20 queued files transfer & verify on disk when Host starts', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-fc1-'));
  const filesData = new Map();
  const vaultItems = [];

  for (let i = 1; i <= 20; i++) {
    const content = new TextEncoder().encode(`fake-photo-bytes-${i}`);
    const hash = await sha256Hex(content);
    const id = `item-${i}`;
    filesData.set(id, content);
    vaultItems.push({
      id,
      filename: `photo_${i}.jpg`,
      dateTaken: '2026-06-15T10:00:00Z',
      encryptedSha256: hash,
      sizeBytes: content.length,
    });
  }

  let confirmed = 0;
  const tm = new HostTransferManager({
    storageFolder: dir,
    downloadChunk: async (item) => {
      const buf = filesData.get(item.id);
      return { chunk: buf, done: true, total: buf.length };
    },
    confirmWithVault: async () => {
      confirmed += 1;
    },
    getDiskSpace: () => ({ ok: true, freeRatio: 0.5 }),
  });

  tm.enqueueMissing(vaultItems);
  await tm.processQueue();

  assert.equal(confirmed, 20);
  assert.equal(tm.getStatus().doneTodayCount, 20);
  assert.equal(tm.getStatus().failures.length, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Final Check 2: Wi-Fi cut mid-download resumes from .part offset without restarting', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-fc2-'));
  const fullBytes = new Uint8Array(1024).fill(42);
  const hash = await sha256Hex(fullBytes);
  const item = {
    id: 'resume-1',
    filename: 'video.mp4',
    dateTaken: '2026-06-15T10:00:00Z',
    encryptedSha256: hash,
    sizeBytes: fullBytes.length,
  };

  let online = true;
  const offsetsSeen = [];
  const tm = new HostTransferManager({
    storageFolder: dir,
    retryBaseDelayMs: 10,
    getNetworkState: () => ({ online, metered: false }),
    getDiskSpace: () => ({ ok: true, freeRatio: 0.5 }),
    downloadChunk: async (_it, offset) => {
      offsetsSeen.push(offset);
      if (offset === 0) {
        // First half arrives, then Wi-Fi drops
        online = false;
        return { chunk: fullBytes.slice(0, 512), done: false, total: fullBytes.length };
      }
      return { chunk: fullBytes.slice(offset), done: true, total: fullBytes.length };
    },
  });

  tm.enqueueMissing([item]);
  await tm.processQueue();
  assert.equal(tm.hasVerifiedFileOnDisk(item), false);
  assert.equal(offsetsSeen[0], 0);

  // Reconnect Wi-Fi and resume
  online = true;
  await tm.resume();
  assert.equal(offsetsSeen.includes(512), true);
  assert.equal(tm.hasVerifiedFileOnDisk(item), true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Final Check 3: Sleep/pause mid-transfer continues cleanly on wake/resume', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-fc3-'));
  const fullBytes = new TextEncoder().encode('sleep-resume-content');
  const hash = await sha256Hex(fullBytes);
  const item = {
    id: 'sleep-1',
    filename: 'sleep.jpg',
    dateTaken: '2026-06-15T10:00:00Z',
    encryptedSha256: hash,
    sizeBytes: fullBytes.length,
  };

  let blockerStates = [];
  const tm = new HostTransferManager({
    storageFolder: dir,
    onPowerBlockerChange: (active) => blockerStates.push(active),
    getDiskSpace: () => ({ ok: true, freeRatio: 0.5 }),
    downloadChunk: async (_it, offset) => {
      if (offset === 0) {
        tm.pause('System sleeping');
        return { chunk: fullBytes.slice(0, 5), done: false, total: fullBytes.length };
      }
      return { chunk: fullBytes.slice(offset), done: true, total: fullBytes.length };
    },
  });

  tm.enqueueMissing([item]);
  await tm.processQueue();
  assert.equal(tm.getStatus().paused, true);
  assert.equal(blockerStates.includes(true), true);
  assert.equal(blockerStates[blockerStates.length - 1], false);

  await tm.resume();
  assert.equal(tm.hasVerifiedFileOnDisk(item), true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Final Check 4 & 7: Online vs Offline Transfer Now, 10x double-press dedup, and signed command check', async () => {
  const mem = new Map();
  const fakeStorage = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => mem.set(k, v),
  };

  // Offline request saves as waiting
  const offRes = await requestTransferToLaptop({
    itemIds: ['p1', 'p2'],
    hostOnline: false,
    storage: fakeStorage,
  });
  assert.equal(offRes.status, 'waiting');
  assert.match(offRes.message, /Laptop is offline/);

  // Press 10 times quickly for same items -> ignored as duplicate
  for (let i = 0; i < 10; i++) {
    const dup = await requestTransferToLaptop({
      itemIds: ['p1', 'p2'],
      hostOnline: true,
      storage: fakeStorage,
    });
    assert.equal(dup.status, 'duplicate_ignored');
  }

  // Online request for new item starts immediately
  let realtimeSent = 0;
  const onRes = await requestTransferToLaptop({
    itemIds: ['p3'],
    hostOnline: true,
    sendRealtime: async () => {
      realtimeSent += 1;
    },
    storage: fakeStorage,
  });
  assert.equal(onRes.status, 'started');
  assert.equal(realtimeSent, 1);

  // Signed command verification rejects forged/unpaired device
  await sodium.ready;
  const kp = sodium.crypto_sign_keypair();
  const cmd = await createSignedTransferCommand({
    action: 'transfer_now',
    itemIds: ['p3'],
    deviceId: 'phone-1',
    signPrivateKeyB64: sodium.to_base64(kp.privateKey),
  });

  const valid = await verifySignedTransferCommand(cmd, [
    { id: 'phone-1', revoked: false, publicKeyB64: sodium.to_base64(kp.publicKey) },
  ]);
  assert.equal(valid.valid, true);

  const rejected = await verifySignedTransferCommand(cmd, [
    { id: 'other-device', revoked: false, publicKeyB64: sodium.to_base64(kp.publicKey) },
  ]);
  assert.equal(rejected.valid, false);
});

test('Final Check 5: Corrupted download fails SHA-256, retries, and never confirms', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-fc5-'));
  const realBytes = new TextEncoder().encode('real-photo');
  const expectedHash = await sha256Hex(realBytes);
  const corruptBytes = new TextEncoder().encode('corrupted-data');

  let attempts = 0;
  let confirmed = 0;
  const tm = new HostTransferManager({
    storageFolder: dir,
    maxRetries: 3,
    retryBaseDelayMs: 5,
    getDiskSpace: () => ({ ok: true, freeRatio: 0.5 }),
    downloadChunk: async () => {
      attempts += 1;
      return { chunk: corruptBytes, done: true, total: corruptBytes.length };
    },
    confirmWithVault: async () => {
      confirmed += 1;
    },
  });

  const item = {
    id: 'bad-1',
    filename: 'corrupt.jpg',
    dateTaken: '2026-06-15T10:00:00Z',
    encryptedSha256: expectedHash,
    sizeBytes: realBytes.length,
  };

  tm.enqueueMissing([item]);
  await tm.processQueue();

  assert.equal(attempts, 3);
  assert.equal(confirmed, 0);
  assert.equal(tm.hasVerifiedFileOnDisk(item), false);
  assert.equal(tm.getStatus().failures.length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Final Check 6: Drive under 5% free space pauses downloads with clear message', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-fc6-'));
  const tm = new HostTransferManager({
    storageFolder: dir,
    getDiskSpace: () => ({ ok: false, freeRatio: 0.03 }),
    downloadChunk: async () => {
      throw new Error('Should not download when disk < 5%');
    },
  });

  tm.enqueueMissing([{ id: 'd1', filename: 'a.jpg', encryptedSha256: 'abc', sizeBytes: 10 }]);
  await tm.processQueue();
  assert.match(tm.getStatus().pauseReason, /under 5%/i);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Final Check 8: Unused heavy canvas/motion files removed and DESIGN.md documents Motion One + reduced-motion', () => {
  assert.equal(fs.existsSync('src/nightSky.js'), false);
  assert.equal(fs.existsSync('src/motion.js'), false);
  assert.equal(fs.existsSync('src/styles/motion.css'), false);
  const designDoc = fs.readFileSync('DESIGN.md', 'utf8');
  assert.match(designDoc, /prefers-reduced-motion/i);
});
