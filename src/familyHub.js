import sodium from 'libsodium-wrappers-sumo';
import { RateLimiter } from './rateLimit.js';

// Unambiguous alphabet: excludes 0, O, 1, I, L
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

export const FAMILY_QUOTA_PRESETS = {
  '10gb': 10 * 1024 * 1024 * 1024,
  '50gb': 50 * 1024 * 1024 * 1024,
  '100gb': 100 * 1024 * 1024 * 1024,
  unlimited: null,
};

export const INVITE_TTL_OPTIONS_MS = {
  '15m': 15 * 60 * 1000,
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
};

export const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

export async function generateFamilyCode() {
  await sodium.ready;
  // Cryptographically secure 4-digit OTP (1000-9999), easy for the whole family to type
  const num = 1000 + sodium.randombytes_uniform(9000);
  return String(num);
}

export async function hashFamilyCode(code) {
  await sodium.ready;
  const normalized = String(code || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  const digest = sodium.crypto_hash_sha256(new TextEncoder().encode(normalized));
  return sodium.to_hex(digest);
}

/**
 * In-memory / pluggable Family Hub service enforcing:
 * - Single-use, expiring, hashed codes with 5-attempt revocation
 * - Per-device, per-account, and per-IP rate limiting
 * - Mandatory owner approval before member becomes active
 * - Zero access to member keys, passwords, recovery words, or decrypted photos
 * - Strict RLS isolation between members
 */
export class FamilyHubService {
  constructor() {
    this.hubs = new Map();
    this.invites = new Map();
    this.members = new Map();
    this.items = new Map(); // itemId -> { id, ownerId, encryptedSha256, sizeBytes, r2Key, copies }
    this.missingFlags = [];
    this.rateLimiter = new RateLimiter({ maxAttempts: 5, windowMs: 15 * 60 * 1000, lockoutMs: 15 * 60 * 1000 });
  }

  createHub({ ownerId, ownerName, name = `${ownerName}'s family laptop`, defaultQuotaBytes = FAMILY_QUOTA_PRESETS['50gb'], hasBackupDrive = false }) {
    const id = `hub-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const hub = {
      id,
      ownerId,
      ownerName,
      name,
      defaultQuotaBytes,
      hasBackupDrive: Boolean(hasBackupDrive),
      lastHeartbeat: new Date().toISOString(),
      online: true,
    };
    this.hubs.set(id, hub);
    return hub;
  }

  async createInvite({ hubId, ownerId, label = 'Family group', ttlMs = INVITE_TTL_OPTIONS_MS['15m'], groupCode = true, nowMs = Date.now() }) {
    const hub = this.hubs.get(hubId);
    if (!hub || hub.ownerId !== ownerId) throw new Error('Only the family laptop owner can make a code.');
    const code = await generateFamilyCode();
    const hashedCode = await hashFamilyCode(code);
    const invite = {
      id: `inv-${nowMs}-${Math.random().toString(36).slice(2, 6)}`,
      hubId,
      label: String(label || 'Family group').trim(),
      hashedCode,
      groupCode: Boolean(groupCode),
      expiresAt: new Date(nowMs + ttlMs).toISOString(),
      usedAt: null,
      usedBy: new Set(),
      attempts: 0,
      revoked: false,
    };
    this.invites.set(invite.id, invite);
    return { invite, plainCode: code };
  }

  async redeemInvite({
    code,
    memberId,
    memberName,
    deviceId = 'dev',
    ip = '0.0.0.0',
    nowMs = Date.now(),
    masterKey,
    password,
    recoveryWords,
  }) {
    // Hard invariant: keys/passwords/recovery words must NEVER be passed to the hub
    if (masterKey || password || recoveryWords) {
      throw new Error('Security violation: member keys or passwords must never be sent to the family laptop.');
    }

    for (const scope of [`dev:${deviceId}`, `acct:${memberId}`, `ip:${ip}`]) {
      const check = this.rateLimiter.checkAllowed(scope, nowMs);
      if (!check.allowed) {
        throw new Error('Too many wrong tries. Please wait before trying again.');
      }
    }

    const candidateHash = await hashFamilyCode(code);
    const matchingInvite = [...this.invites.values()].find((inv) => inv.hashedCode === candidateHash);

    if (!matchingInvite) {
      // Increment attempts on active unrevoked invites for brute-force protection
      for (const inv of this.invites.values()) {
        if (!inv.usedAt && !inv.revoked) {
          inv.attempts += 1;
          if (inv.attempts >= 5) inv.revoked = true;
        }
      }
      this.rateLimiter.recordFailure(`dev:${deviceId}`, nowMs);
      this.rateLimiter.recordFailure(`acct:${memberId}`, nowMs);
      this.rateLimiter.recordFailure(`ip:${ip}`, nowMs);
      throw new Error('That code did not work.');
    }

    if (matchingInvite.revoked) {
      throw new Error('This code was locked after too many wrong tries.');
    }
    if (!matchingInvite.groupCode && matchingInvite.usedAt) {
      throw new Error('This code was already used.');
    }
    if (matchingInvite.usedBy?.has(memberId)) {
      throw new Error('You already requested to join with this code.');
    }
    if (nowMs > new Date(matchingInvite.expiresAt).getTime()) {
      throw new Error('This code has expired. Ask for a new one.');
    }

    if (!matchingInvite.groupCode) {
      matchingInvite.usedAt = new Date(nowMs).toISOString();
    }
    matchingInvite.usedBy?.add(memberId);
    const hub = this.hubs.get(matchingInvite.hubId);

    const memberRecord = {
      id: `mem-${nowMs}-${Math.random().toString(36).slice(2, 6)}`,
      hubId: hub.id,
      memberId,
      memberName: String(memberName || matchingInvite.label).trim(),
      status: 'pending', // Always requires owner approval
      quotaBytes: hub.defaultQuotaBytes,
      usedBytes: 0,
      lastBackupAt: null,
      removedAt: null,
    };
    this.members.set(memberRecord.id, memberRecord);
    return {
      status: 'pending',
      ownerName: hub.ownerName,
      message: `Waiting for ${hub.ownerName} to approve`,
      memberRecord,
    };
  }

  approveMember({ hubId, ownerId, memberRecordId }) {
    const hub = this.hubs.get(hubId);
    if (!hub || hub.ownerId !== ownerId) throw new Error('Only the owner can approve.');
    const rec = this.members.get(memberRecordId);
    if (!rec || rec.hubId !== hubId) throw new Error('Request not found.');
    rec.status = 'active';
    return rec;
  }

  declineMember({ hubId, ownerId, memberRecordId }) {
    const hub = this.hubs.get(hubId);
    if (!hub || hub.ownerId !== ownerId) throw new Error('Only the owner can decline.');
    const rec = this.members.get(memberRecordId);
    if (!rec || rec.hubId !== hubId) throw new Error('Request not found.');
    this.members.delete(memberRecordId);
    return true;
  }

  addEncryptedMemberItem({ memberId, hubId, item }) {
    const rec = [...this.members.values()].find((m) => m.hubId === hubId && m.memberId === memberId);
    if (!rec || rec.status !== 'active') {
      throw new Error('Member is not active on this family laptop.');
    }
    if (rec.quotaBytes !== null && rec.usedBytes + item.sizeBytes > rec.quotaBytes) {
      const hub = this.hubs.get(hubId);
      return {
        accepted: false,
        quotaExceeded: true,
        message: `The family laptop is full. Ask ${hub?.ownerName || 'the owner'} to make more room.`,
      };
    }
    rec.usedBytes += item.sizeBytes;
    rec.lastBackupAt = new Date().toISOString();
    const record = {
      ...item,
      ownerId: memberId,
      hubId,
      lockedOnly: true,
      copies: item.copies || ['cloud'],
    };
    this.items.set(item.id, record);
    const nearLimit = rec.quotaBytes !== null && rec.usedBytes / rec.quotaBytes >= 0.8;
    return { accepted: true, nearLimit, item: record };
  }

  /**
   * RLS-enforced read for members: a member can ONLY read their own items.
   */
  listMemberItems({ requesterId, targetMemberId }) {
    if (requesterId !== targetMemberId) {
      throw new Error('Access denied: you can only see your own photos.');
    }
    return [...this.items.values()].filter((it) => it.ownerId === targetMemberId);
  }

  /**
   * Hub owner can ONLY read encrypted blob metadata of active members, never decrypted content.
   */
  listEncryptedBlobsForHub({ ownerId, hubId }) {
    const hub = this.hubs.get(hubId);
    if (!hub || hub.ownerId !== ownerId) throw new Error('Access denied.');
    const activeIds = new Set(
      [...this.members.values()]
        .filter((m) => m.hubId === hubId && m.status === 'active')
        .map((m) => m.memberId)
    );
    return [...this.items.values()]
      .filter((it) => activeIds.has(it.ownerId))
      .map((it) => ({
        id: it.id,
        ownerId: it.ownerId,
        encryptedSha256: it.encryptedSha256,
        sizeBytes: it.sizeBytes,
        lockedOnly: true,
      }));
  }

  removeMember({ hubId, ownerId, memberRecordId, nowMs = Date.now() }) {
    const hub = this.hubs.get(hubId);
    if (!hub || hub.ownerId !== ownerId) throw new Error('Only the owner can remove a member.');
    const rec = this.members.get(memberRecordId);
    if (!rec || rec.hubId !== hubId) throw new Error('Member not found.');
    rec.status = 'removed';
    rec.removedAt = new Date(nowMs).toISOString();
    return {
      status: 'removed',
      keepUntil: new Date(nowMs + THIRTY_DAYS_MS).toISOString(),
      deletedCount: 0, // Never deletes immediately
    };
  }

  finalizeRemovedMemberDeletion({ hubId, ownerId, memberRecordId, ownerConfirmed, memberNotified, nowMs = Date.now() }) {
    const hub = this.hubs.get(hubId);
    if (!hub || hub.ownerId !== ownerId) throw new Error('Access denied.');
    const rec = this.members.get(memberRecordId);
    if (!rec || rec.status !== 'removed' || !rec.removedAt) {
      throw new Error('Member is not in the 30-day waiting period.');
    }
    if (nowMs - new Date(rec.removedAt).getTime() < THIRTY_DAYS_MS) {
      throw new Error('Must keep locked files for 30 days so the member can download everything back.');
    }
    if (!ownerConfirmed || !memberNotified) {
      throw new Error('Needs final owner confirmation and member notice before deleting anything.');
    }
    let deleted = 0;
    for (const [id, it] of this.items.entries()) {
      if (it.ownerId === rec.memberId && it.hubId === hubId) {
        this.items.delete(id);
        deleted += 1;
      }
    }
    return { deletedCount: deleted };
  }

  reportManualFolderDeletion({ hubId, memberId, itemId, hasSecondCopy = false }) {
    const item = this.items.get(itemId);
    if (!item) return null;
    item.missingOnHub = true;
    const flag = {
      hubId,
      memberId,
      itemId,
      status: 'Missing',
      recopiedFromSecondCopy: Boolean(hasSecondCopy),
    };
    if (hasSecondCopy) {
      item.missingOnHub = false;
    }
    this.missingFlags.push(flag);
    return flag;
  }

  canMemberFreeUpSpace(item) {
    const verifiedCopies = Array.isArray(item?.copies) ? item.copies.length : 0;
    return verifiedCopies >= 2;
  }
}

export function formatMemberBackupStatus(lastBackupAt, nowMs = Date.now()) {
  if (!lastBackupAt) return 'Has not backed up yet';
  const days = Math.floor((nowMs - new Date(lastBackupAt).getTime()) / (24 * 60 * 60 * 1000));
  if (days <= 0) return 'Backed up today';
  if (days === 1) return 'Backed up yesterday';
  return `Hasn't backed up in ${days} days`;
}
