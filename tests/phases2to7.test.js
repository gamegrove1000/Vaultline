import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sodium from 'libsodium-wrappers-sumo';
import { createRequire } from 'node:module';
import {
  splitSecretInto3Shares,
  combineShares2of3,
  createTrustedContactShares,
  decryptContactShare,
} from '../src/shamir.js';
import { RateLimiter } from '../src/rateLimit.js';
import { validateScopedLink, PRESIGN_TTL_MS } from '../worker/r2-worker.js';
import { UsageCounter } from '../src/usageCounter.js';

const require = createRequire(import.meta.url);
const {
  canRemoveFromLaptop,
  handleManualDeletions,
  checkStorageBudget,
  moveLibraryVerified,
  runWeeklyIntegrityCheck,
} = require('../host-app/hostLibrary.js');

test('Phase 2: Shamir 2-of-3 splits and restores exact 32-byte master key, and contact shares are encrypted', async () => {
  await sodium.ready;
  const masterKey = sodium.randombytes_buf(32);
  const shares = await splitSecretInto3Shares(masterKey);
  assert.equal(shares.length, 3);

  assert.deepEqual(combineShares2of3([shares[0], shares[1]]), masterKey);
  assert.deepEqual(combineShares2of3([shares[1], shares[2]]), masterKey);
  assert.deepEqual(combineShares2of3([shares[0], shares[2]]), masterKey);

  const c1 = sodium.crypto_box_keypair();
  const c2 = sodium.crypto_box_keypair();
  const c3 = sodium.crypto_box_keypair();
  const sealed = await createTrustedContactShares(masterKey, [
    sodium.to_base64(c1.publicKey),
    sodium.to_base64(c2.publicKey),
    sodium.to_base64(c3.publicKey),
  ]);
  const s1 = await decryptContactShare(sealed[0], sodium.to_base64(c1.publicKey), sodium.to_base64(c1.privateKey));
  const s3 = await decryptContactShare(sealed[2], sodium.to_base64(c3.publicKey), sodium.to_base64(c3.privateKey));
  assert.deepEqual(combineShares2of3([s1, s3]), masterKey);
});

test('Phase 3: RateLimiter locks after 5 failures and R2 scoped links enforce 5-min expiry, 1 file, and size limit', () => {
  const rl = new RateLimiter({ maxAttempts: 5, windowMs: 60_000, lockoutMs: 60_000 });
  const now = 1_000_000;
  for (let i = 0; i < 5; i++) rl.recordFailure('user@gmail.com', now + i);
  assert.equal(rl.checkAllowed('user@gmail.com', now + 1000).allowed, false);

  const ok = validateScopedLink({
    linkKey: 'a.vlt2',
    requestKey: 'a.vlt2',
    expiresAt: now + PRESIGN_TTL_MS,
    contentLength: 1024,
    maxBytes: 2048,
    nowMs: now + 1000,
  });
  assert.equal(ok.ok, true);

  // Wrong file, expired, or oversized fails
  assert.equal(validateScopedLink({ linkKey: 'a.vlt2', requestKey: 'b.vlt2', expiresAt: now + 5000, nowMs: now }).ok, false);
  assert.equal(validateScopedLink({ linkKey: 'a.vlt2', requestKey: 'a.vlt2', expiresAt: now - 1, nowMs: now }).ok, false);
  assert.equal(validateScopedLink({ linkKey: 'a.vlt2', requestKey: 'a.vlt2', expiresAt: now + 5000, contentLength: 9999, maxBytes: 2048, nowMs: now }).ok, false);
});

test('Phase 4: Host library blocks single-copy removal, pauses >20 manual deletes, verifies moves & weekly integrity', async () => {
  assert.equal(canRemoveFromLaptop({ otherVerifiedCopies: 0, inVault: false }), false);
  assert.equal(canRemoveFromLaptop({ otherVerifiedCopies: 1, inVault: false }), true);

  const missing25 = Array.from({ length: 25 }, (_, i) => ({ id: `m-${i}` }));
  const delRes = handleManualDeletions(missing25);
  assert.equal(delRes.pauseSync, true);
  assert.equal(delRes.marked[0].status, 'Missing on this laptop');

  assert.equal(checkStorageBudget({ usedBytes: 50, capBytes: 100, freeDiskBytes: 5, totalDiskBytes: 100 }).pauseNewDownloads, true);

  const srcDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vlt-move-src-'));
  const destDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vlt-move-dst-'));
  const rel = path.join('2025', '01', 'a.vlt2');
  fs.mkdirSync(path.dirname(path.join(srcDir, rel)), { recursive: true });
  const data = Buffer.from([1, 2, 3, 4]);
  fs.writeFileSync(path.join(srcDir, rel), data);

  await sodium.ready;
  const sha = sodium.to_hex(sodium.crypto_hash_sha256(data));

  const moved = await moveLibraryVerified({ items: [{ relativePath: rel }], srcDir, destDir });
  assert.equal(moved.movedCount, 1);

  const integrity = await runWeeklyIntegrityCheck({
    items: [{ id: 'a', relativePath: rel, expectedSha256: sha }],
    hostFolder: destDir,
  });
  assert.equal(integrity.ok, true);

  fs.rmSync(srcDir, { recursive: true, force: true });
  fs.rmSync(destDir, { recursive: true, force: true });
});

test('Phase 7: UsageCounter tracks vault bytes, bandwidth, and item counts', async () => {
  let store = {};
  const counter = new UsageCounter({
    async load() { return store; },
    async save(next) { store = next; },
  });
  await counter.recordUpload('u1', 1000);
  await counter.recordDownload('u1', 500);
  const totals = await counter.getTotals();
  assert.equal(totals.users, 1);
  assert.equal(totals.vaultBytes, 1000);
  assert.equal(totals.bandwidthBytes, 1500);
  assert.equal(totals.itemCount, 1);
});
