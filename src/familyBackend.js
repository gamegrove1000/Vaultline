import sodium from 'libsodium-wrappers-sumo';
import { supabase, sessionManager } from './supabaseClient.js';
import { getStorageApiUrl, MISSING_STORAGE_API_URL_MESSAGE } from './config.js';

export const FAMILY_QUOTA_PRESETS = {
  '10gb': 10 * 1024 * 1024 * 1024,
  '50gb': 50 * 1024 * 1024 * 1024,
  '100gb': 100 * 1024 * 1024 * 1024,
  unlimited: null,
};

export const GROUP_TTL_SECONDS = {
  '24h': 24 * 3600,
  '7d': 7 * 24 * 3600,
  '30d': 30 * 24 * 3600,
};

export const LAPTOP_TTL_SECONDS = {
  '24h': 24 * 3600,
  '7d': 7 * 24 * 3600,
};

/**
 * Normalise user-typed FAM- or LAP- code and format cleanly as XXX-XXXX-YYYY while typing.
 */
export function normalizeEnteredCode(raw) {
  return String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function formatCodeLive(raw) {
  const clean = normalizeEnteredCode(raw);
  if (clean.length <= 3) return clean;
  if (clean.length <= 7) return `${clean.slice(0, 3)}-${clean.slice(3)}`;
  return `${clean.slice(0, 3)}-${clean.slice(3, 7)}-${clean.slice(7, 11)}`;
}

export function formatMemberBackupStatus(lastBackupAt, nowMs = Date.now()) {
  if (!lastBackupAt) return 'Has not backed up yet';
  const days = Math.floor((nowMs - new Date(lastBackupAt).getTime()) / (24 * 60 * 60 * 1000));
  if (days <= 0) return 'Backed up today';
  if (days === 1) return 'Backed up yesterday';
  return `Has not backed up in ${days} days`;
}

/**
 * Generate or load this device's X25519 public/private keypair for receiving sealed Family Group keys.
 * Private key stays on-device; only public_key is shared with the group owner.
 */
export async function getOrCreateMemberBoxKeypair(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  await sodium.ready;
  const KEY = 'subern_member_box_kp_v1';
  try {
    const raw = storage?.getItem(KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.publicKeyB64 && parsed?.privateKeyB64) return parsed;
    }
  } catch {
    // generate fresh below
  }
  const kp = sodium.crypto_box_keypair();
  const out = {
    publicKeyB64: sodium.to_base64(kp.publicKey),
    privateKeyB64: sodium.to_base64(kp.privateKey),
  };
  try {
    storage?.setItem(KEY, JSON.stringify(out));
  } catch {
    // ignore in non-browser tests
  }
  return out;
}

export async function generateGroupKey() {
  await sodium.ready;
  return sodium.randombytes_buf(32);
}

export async function wrapGroupKeyForMember(groupKeyBytes, memberPublicKeyB64) {
  await sodium.ready;
  const pub = sodium.from_base64(memberPublicKeyB64);
  const sealed = sodium.crypto_box_seal(groupKeyBytes, pub);
  return sodium.to_base64(sealed);
}

export async function unwrapGroupKeyForMember(wrappedB64, publicKeyB64, privateKeyB64) {
  await sodium.ready;
  const sealed = sodium.from_base64(wrappedB64);
  const pub = sodium.from_base64(publicKeyB64);
  const priv = sodium.from_base64(privateKeyB64);
  return sodium.crypto_box_seal_open(sealed, pub, priv);
}

/**
 * Real network client calling Supabase RPCs/tables first, and falling back to the live
 * Supabase-JWT-verified Cloudflare Worker RPC (/api/rpc/<action>) if Postgres tables
 * have not yet been applied in the Supabase SQL Editor. Never uses in-memory simulations!
 */
export class RealFamilyClient {
  constructor({
    supabaseClient = supabase,
    workerUrl = getStorageApiUrl(),
    fetchFn = fetch,
    deviceId = null,
  } = {}) {
    this.supabase = supabaseClient;
    this.workerUrl = String(workerUrl || '').replace(/\/+$/, '');
    this.fetchFn = fetchFn;
    this.deviceId = deviceId;
  }

  async getAccessToken() {
    if (!this.supabase?.auth) return null;
    if (this.supabase === supabase) {
      const fresh = await sessionManager.ensureFreshSession();
      if (fresh?.access_token) return fresh.access_token;
    }
    const { data } = await this.supabase.auth.getSession();
    return data?.session?.access_token || null;
  }

  async callEdgeRpc(action, payload = {}) {
    if (!this.workerUrl) {
      return { ok: false, reason: 'not_configured', message: MISSING_STORAGE_API_URL_MESSAGE };
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return { ok: false, reason: 'offline', message: 'No internet. Try again when you are online.' };
    }
    const jwt = await this.getAccessToken();
    if (!jwt) {
      return { ok: false, reason: 'not_signed_in', message: 'Sign in first to use family features.' };
    }
    let res = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        res = await this.fetchFn(`${this.workerUrl}/api/rpc/${action}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${jwt}`,
            ...(this.deviceId ? { 'X-Device-Id': this.deviceId } : {}),
          },
          body: JSON.stringify(payload),
          ...(typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? { signal: AbortSignal.timeout(12000) } : {}),
        });
        if (res.status < 502 || attempt === 1) break;
      } catch {
        if (attempt === 1) {
          return { ok: false, reason: 'offline', message: 'No internet. Try again when you are online.' };
        }
      }
      await new Promise((r) => setTimeout(r, 350));
    }
    const data = await res.json().catch(() => null);
    if (!data) {
      return { ok: false, reason: 'server_error', message: 'Something went wrong on our side. Tap to try again, or send a report.' };
    }
    return data;
  }

  async connectionCheck() {
    const jwt = await this.getAccessToken();
    if (!jwt) {
      return { signedIn: false, serverReachable: false, cloudStorageReachable: false, deviceRegistered: false };
    }
    const res = await this.callEdgeRpc('connection_check');
    return {
      signedIn: Boolean(res.signedIn),
      serverReachable: Boolean(res.serverReachable),
      cloudStorageReachable: Boolean(res.cloudStorageReachable),
      deviceRegistered: Boolean(res.deviceRegistered),
    };
  }

  async registerDevice({ id, name, type = 'phone', publicKey = '', signPublicKey = null }) {
    this.deviceId = id;
    if (this.supabase) {
      const { data: u } = await this.supabase.auth.getUser();
      if (u?.user?.id) {
        await this.supabase
          .from('devices')
          .upsert({ id, user_id: u.user.id, name, type, public_key: publicKey, sign_public_key: signPublicKey, last_seen: new Date().toISOString() })
          .then(() => {})
          .catch(() => {});
      }
    }
    return this.callEdgeRpc('register_device', { id, name, type, public_key: publicKey, sign_public_key: signPublicKey });
  }

  async listDevices() {
    if (this.supabase) {
      const { data, error } = await this.supabase.from('devices').select('*').eq('revoked', false);
      if (!error && Array.isArray(data) && data.length > 0) return data;
    }
    const res = await this.callEdgeRpc('list_devices');
    return res.devices || [];
  }

  async createFamilyGroup({ name, ownerName, requireApproval = true, publicKey = null, wrappedGroupKey = null }) {
    let pgGroupId = null;
    if (this.supabase) {
      const { data, error } = await this.supabase.rpc('create_family_group', {
        p_name: name,
        p_owner_name: ownerName,
        p_require_approval: requireApproval,
        p_owner_public_key: publicKey,
        p_owner_wrapped_group_key: wrappedGroupKey,
      });
      if (!error && data?.group_id) {
        pgGroupId = data.group_id;
      }
    }
    // Always sync with identical group_id to Edge RPC so Cloudflare R2 path guard and codes share the exact UUID
    return this.callEdgeRpc('create_family_group', {
      ...(pgGroupId ? { id: pgGroupId } : {}),
      name,
      owner_name: ownerName,
      require_approval: requireApproval,
      public_key: publicKey,
      wrapped_group_key: wrappedGroupKey,
    });
  }

  async createGroupCode({ groupId, ttlSeconds = GROUP_TTL_SECONDS['7d'], maxUses = 10 }) {
    return this.callEdgeRpc('create_group_code', {
      group_id: groupId,
      ttl_seconds: ttlSeconds,
      max_uses: maxUses,
    });
  }

  async redeemGroupCode({ code, displayName, publicKey = null, _testNowMs, _testIp }) {
    return this.callEdgeRpc('redeem_group_code', {
      code,
      display_name: displayName,
      public_key: publicKey,
      _testNowMs,
      _testIp,
    });
  }

  async approveGroupMember({ groupId, memberUserId, wrappedGroupKey = null }) {
    return this.callEdgeRpc('approve_group_member', {
      group_id: groupId,
      member_user_id: memberUserId,
      wrapped_group_key: wrappedGroupKey,
    });
  }

  async declineGroupMember({ groupId, memberUserId }) {
    return this.callEdgeRpc('decline_group_member', {
      group_id: groupId,
      member_user_id: memberUserId,
    });
  }

  async removeGroupMember({ groupId, memberUserId, rotatedWrappedKeys = null }) {
    return this.callEdgeRpc('remove_group_member', {
      group_id: groupId,
      member_user_id: memberUserId,
      rotated_wrapped_keys: rotatedWrappedKeys,
    });
  }

  async leaveGroup({ groupId }) {
    return this.callEdgeRpc('leave_group', { group_id: groupId });
  }

  async setAutoShareNewPhotos({ groupId, autoShareNew }) {
    return this.callEdgeRpc('update_group_member_prefs', {
      group_id: groupId,
      auto_share_new: Boolean(autoShareNew),
    });
  }

  async addFamilyAlbumItem({ groupId, id, keyVersion, r2PreviewKey, r2OriginalKey = null, sha256, sizeBytes = 0, encryptedMetadata = '{}' }) {
    return this.callEdgeRpc('add_family_album_item', {
      group_id: groupId,
      id,
      key_version: keyVersion,
      r2_preview_key: r2PreviewKey,
      r2_original_key: r2OriginalKey,
      sha256,
      size_bytes: sizeBytes,
      encrypted_metadata: encryptedMetadata,
    });
  }

  async listFamilyAlbumItems({ groupId }) {
    return this.callEdgeRpc('list_family_album_items', { group_id: groupId });
  }

  async registerFamilyLaptop({ deviceId, name, ownerName, defaultQuotaBytes = FAMILY_QUOTA_PRESETS['50gb'], freeDiskBytes = null, hasBackupDrive = false }) {
    let pgLaptopId = null;
    if (this.supabase) {
      const { data, error } = await this.supabase.rpc('register_family_laptop', {
        p_device_id: deviceId,
        p_name: name,
        p_owner_name: ownerName,
        p_default_quota_bytes: defaultQuotaBytes,
      });
      if (!error && data?.laptop_id) {
        pgLaptopId = data.laptop_id;
      }
    }
    return this.callEdgeRpc('register_family_laptop', {
      ...(pgLaptopId ? { id: pgLaptopId } : {}),
      device_id: deviceId,
      name,
      owner_name: ownerName,
      default_quota_bytes: defaultQuotaBytes,
      free_disk_bytes: freeDiskBytes,
      has_backup_drive: hasBackupDrive,
    });
  }

  async createLaptopCode({ laptopId, deviceId, ttlSeconds = LAPTOP_TTL_SECONDS['24h'], maxUses = 10 }) {
    return this.callEdgeRpc('create_laptop_code', {
      laptop_id: laptopId,
      device_id: deviceId,
      ttl_seconds: ttlSeconds,
      max_uses: maxUses,
    });
  }

  async redeemLaptopCode({ code, displayName, _testNowMs, _testIp }) {
    return this.callEdgeRpc('redeem_laptop_code', {
      code,
      display_name: displayName,
      _testNowMs,
      _testIp,
    });
  }

  async approveLaptopMember({ laptopId, memberUserId }) {
    return this.callEdgeRpc('approve_laptop_member', {
      laptop_id: laptopId,
      member_user_id: memberUserId,
    });
  }

  async declineLaptopMember({ laptopId, memberUserId }) {
    return this.callEdgeRpc('decline_laptop_member', {
      laptop_id: laptopId,
      member_user_id: memberUserId,
    });
  }

  async removeLaptopMember({ laptopId, memberUserId }) {
    return this.callEdgeRpc('remove_laptop_member', {
      laptop_id: laptopId,
      member_user_id: memberUserId,
    });
  }

  async leaveFamilyLaptop({ laptopId }) {
    return this.callEdgeRpc('leave_family_laptop', {
      laptop_id: laptopId,
    });
  }

  async updateLaptopMemberQuota({ laptopId, memberUserId, quotaBytes }) {
    return this.callEdgeRpc('update_laptop_member_quota', {
      laptop_id: laptopId,
      member_user_id: memberUserId,
      quota_bytes: quotaBytes,
    });
  }

  async getMyFamilyState() {
    return this.callEdgeRpc('get_my_family_state');
  }

  async upsertVaultItem(item) {
    const res = await this.callEdgeRpc('upsert_vault_item', { item });
    if (res?.ok && this.supabase) {
      const { data: u } = await this.supabase.auth.getUser();
      if (u?.user?.id) {
        await this.supabase
          .from('vault_items')
          .upsert({
            id: item.id,
            user_id: u.user.id,
            sha256: item.sha256,
            size_bytes: Number(item.size_bytes || 0),
            storage_status: item.storage_status || 'vault only',
            destination: item.destination || 'personal',
            family_laptop_id: item.family_laptop_id || null,
            r2_key: item.r2_key || null,
            r2_thumb_key: item.r2_thumb_key || null,
            encrypted_metadata: item.encrypted_metadata || '{}',
          })
          .then(() => {})
          .catch(() => {});
      }
    }
    return res;
  }

  async listVaultItems() {
    return this.callEdgeRpc('list_vault_items');
  }

  async confirmVaultItem({ itemId, verifiedSha256 }) {
    return this.callEdgeRpc('confirm_vault_item', { item_id: itemId, verified_sha256: verifiedSha256 });
  }

  async sendTransferCommand({ targetLaptopId = null, itemIds = [], hostOnline = false }) {
    return this.callEdgeRpc('send_transfer_command', {
      target_laptop_id: targetLaptopId,
      item_ids: itemIds,
      host_online: hostOnline,
    });
  }
}
