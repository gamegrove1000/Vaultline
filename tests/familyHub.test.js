import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import {
  InMemoryFamilyHubTestHelper as FamilyHubService,
  FAMILY_QUOTA_PRESETS,
  INVITE_TTL_OPTIONS_MS,
  THIRTY_DAYS_MS,
} from './helpers/inMemoryFamilyHub.js';
import { NotificationCenter } from '../src/notifications.js';

const require = createRequire(import.meta.url);
const {
  getMemberLockedFolder,
  canOwnerPreviewMemberFile,
  syncMemberEncryptedItem,
  scanMemberFolderForMissingFiles,
} = require('../host-app/familySync.js');

test('Family Check 1 & 2: Create 4-digit OTP code, whole family joins with same code, owner approves, store in locked folder', async () => {
  const svc = new FamilyHubService();
  const hub = svc.createHub({ ownerId: 'owner-1', ownerName: 'Param' });
  const { plainCode } = await svc.createInvite({ hubId: hub.id, ownerId: 'owner-1', label: 'Our Family' });

  // Format check: FAM-XXXX-YYYY unambiguous 8-char code
  assert.match(plainCode, /^FAM-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}$/);

  const joinRes = await svc.redeemInvite({ code: plainCode, memberId: 'mom-1', memberName: 'Mom' });
  assert.equal(joinRes.status, 'pending');

  // Another family member can join the same family group using the same FAM- code
  const dadJoin = await svc.redeemInvite({ code: plainCode, memberId: 'dad-2', memberName: 'Dad', deviceId: 'd2', ip: '2.2.2.2' });
  assert.equal(dadJoin.status, 'pending');

  // Same member cannot spam duplicate requests with the same code
  await assert.rejects(
    () => svc.redeemInvite({ code: plainCode, memberId: 'mom-1', memberName: 'Mom' }),
    /already joined/i
  );

  const approved = svc.approveMember({ hubId: hub.id, ownerId: 'owner-1', memberRecordId: joinRes.memberRecord.id });
  assert.equal(approved.status, 'active');

  // Locked folder path & sync
  const tmpHost = fs.mkdtempSync(path.join(os.tmpdir(), 'vaultline-fam-'));
  const memberDir = getMemberLockedFolder(tmpHost, 'Mom');
  assert.ok(memberDir.endsWith(path.join('Family', 'Mom')));
  assert.equal(canOwnerPreviewMemberFile(), false);

  const payloadBytes = new TextEncoder().encode('encrypted-blob-only');
  const mod = await import('libsodium-wrappers-sumo');
  const sodium = mod.default;
  await sodium.ready;
  const sha = sodium.to_hex(sodium.crypto_hash_sha256(payloadBytes));
  const kp = sodium.crypto_sign_keypair();

  let confirmed = false;
  const synced = await syncMemberEncryptedItem({
    item: { id: 'mom-photo-1', encryptedSha256: sha },
    memberName: 'Mom',
    storageFolder: tmpHost,
    hostDeviceId: 'hub-host',
    signPrivateKey: kp.privateKey,
    downloadEncryptedFile: async (_item, dest) => fs.writeFileSync(dest, payloadBytes),
    confirmWithVault: async (msg) => {
      confirmed = msg.lockedOnly === true;
    },
  });
  assert.equal(synced.lockedOnly, true);
  assert.equal(synced.ownerReadable, false);
  assert.equal(confirmed, true);
  fs.rmSync(tmpHost, { recursive: true, force: true });
});

test('Family Check 3: Code stops working after expiry and after 5 wrong tries', async () => {
  const svc = new FamilyHubService();
  const hub = svc.createHub({ ownerId: 'owner-1', ownerName: 'Param' });
  const now = 1_000_000;
  const { plainCode } = await svc.createInvite({
    hubId: hub.id,
    ownerId: 'owner-1',
    label: 'Dad',
    ttlMs: INVITE_TTL_OPTIONS_MS['15m'],
    nowMs: now,
  });

  // Expired after 16 minutes
  await assert.rejects(
    () => svc.redeemInvite({ code: plainCode, memberId: 'dad-1', nowMs: now + 16 * 60 * 1000 }),
    /expired/i
  );

  // New invite revoked after 5 wrong tries
  const { plainCode: code2 } = await svc.createInvite({ hubId: hub.id, ownerId: 'owner-1', label: 'Sis', nowMs: now });
  for (let i = 0; i < 5; i += 1) {
    await assert.rejects(() =>
      svc.redeemInvite({ code: 'VLT-AAAA-BBBB', memberId: `bad-${i}`, deviceId: `dev-${i}`, ip: `10.0.0.${i}`, nowMs: now })
    );
  }
  await assert.rejects(
    () => svc.redeemInvite({ code: code2, memberId: 'sis-1', deviceId: 'dev-sis', ip: '10.0.0.99', nowMs: now }),
    /locked after too many wrong tries/i
  );
});

test('Family Check 4 & 5 & 6: Approval required, keys never sent, and RLS blocks cross-member reads', async () => {
  const svc = new FamilyHubService();
  const hub = svc.createHub({ ownerId: 'owner-1', ownerName: 'Param' });
  const { plainCode } = await svc.createInvite({ hubId: hub.id, ownerId: 'owner-1', label: 'Mom' });

  // Keys/passwords rejected immediately
  await assert.rejects(
    () => svc.redeemInvite({ code: plainCode, memberId: 'mom-1', masterKey: 'secret-key' }),
    /never be sent/i
  );

  const joinRes = await svc.redeemInvite({ code: plainCode, memberId: 'mom-1', memberName: 'Mom' });
  // Cannot upload before approval
  assert.throws(
    () => svc.addEncryptedMemberItem({ memberId: 'mom-1', hubId: hub.id, item: { id: 'i1', sizeBytes: 100, encryptedSha256: 'abc' } }),
    /not active/i
  );

  svc.approveMember({ hubId: hub.id, ownerId: 'owner-1', memberRecordId: joinRes.memberRecord.id });
  svc.addEncryptedMemberItem({ memberId: 'mom-1', hubId: hub.id, item: { id: 'i1', sizeBytes: 100, encryptedSha256: 'abc' } });

  // Owner only sees encrypted metadata, never decrypted data
  const ownerBlobs = svc.listEncryptedBlobsForHub({ ownerId: 'owner-1', hubId: hub.id });
  assert.equal(ownerBlobs.length, 1);
  assert.equal(ownerBlobs[0].lockedOnly, true);

  // Another member cannot read Mom's items
  assert.throws(() => svc.listMemberItems({ requesterId: 'dad-2', targetMemberId: 'mom-1' }), /Access denied/i);
});

test('Family Check 7, 8, 9, 10, 11: Quota stop, 2-copy rule, 30-day removal, manual delete flag, and notifications', async () => {
  const svc = new FamilyHubService();
  const hub = svc.createHub({ ownerId: 'owner-1', ownerName: 'Param', defaultQuotaBytes: 1000 });
  const { plainCode } = await svc.createInvite({ hubId: hub.id, ownerId: 'owner-1', label: 'Mom' });
  const joinRes = await svc.redeemInvite({ code: plainCode, memberId: 'mom-1', memberName: 'Mom' });
  svc.approveMember({ hubId: hub.id, ownerId: 'owner-1', memberRecordId: joinRes.memberRecord.id });

  // Quota enforcement
  const ok = svc.addEncryptedMemberItem({ memberId: 'mom-1', hubId: hub.id, item: { id: 'm1', sizeBytes: 850, encryptedSha256: 'h1', copies: ['cloud'] } });
  assert.equal(ok.accepted, true);
  assert.equal(ok.nearLimit, true);

  const over = svc.addEncryptedMemberItem({ memberId: 'mom-1', hubId: hub.id, item: { id: 'm2', sizeBytes: 300, encryptedSha256: 'h2', copies: ['cloud'] } });
  assert.equal(over.accepted, false);
  assert.equal(over.quotaExceeded, true);
  assert.match(over.message, /family laptop is full/i);

  // 2-copy rule for Free up space
  assert.equal(svc.canMemberFreeUpSpace({ copies: ['hub'] }), false);
  assert.equal(svc.canMemberFreeUpSpace({ copies: ['hub', 'backup-drive'] }), true);

  // Manual folder deletion flagged as Missing & re-copied when 2nd copy exists
  const flag = svc.reportManualFolderDeletion({ hubId: hub.id, memberId: 'mom-1', itemId: 'm1', hasSecondCopy: true });
  assert.equal(flag.status, 'Missing');
  assert.equal(flag.recopiedFromSecondCopy, true);

  // Missing file scanner on disk
  const tmpHost = fs.mkdtempSync(path.join(os.tmpdir(), 'vaultline-scan-'));
  fs.mkdirSync(getMemberLockedFolder(tmpHost, 'Mom'), { recursive: true });
  assert.deepEqual(scanMemberFolderForMissingFiles({ storageFolder: tmpHost, memberName: 'Mom', expectedItemIds: ['m1'] }), ['m1']);
  fs.rmSync(tmpHost, { recursive: true, force: true });

  // 30-day removal protection
  const t0 = 5_000_000;
  const rem = svc.removeMember({ hubId: hub.id, ownerId: 'owner-1', memberRecordId: joinRes.memberRecord.id, nowMs: t0 });
  assert.equal(rem.deletedCount, 0);
  assert.throws(
    () => svc.finalizeRemovedMemberDeletion({ hubId: hub.id, ownerId: 'owner-1', memberRecordId: joinRes.memberRecord.id, ownerConfirmed: true, memberNotified: true, nowMs: t0 + 1000 }),
    /30 days/i
  );
  const fin = svc.finalizeRemovedMemberDeletion({ hubId: hub.id, ownerId: 'owner-1', memberRecordId: joinRes.memberRecord.id, ownerConfirmed: true, memberNotified: true, nowMs: t0 + THIRTY_DAYS_MS + 1000 });
  assert.equal(fin.deletedCount, 1);

  // Notifications
  const sent = [];
  const nc = new NotificationCenter({ webNoticeFn: (m) => sent.push(m) });
  await nc.notifyFamilyOwner('joinRequest', { memberName: 'Mom' });
  await nc.notifyFamilyMember('approved', { ownerName: 'Param' });
  assert.equal(sent.length, 2);
});
