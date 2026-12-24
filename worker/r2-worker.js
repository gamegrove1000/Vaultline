import {
  LEGACY_WORKER_SYSTEM_STATE_KEY,
  LEGACY_WORKER_CODE_PEPPER,
  LEGACY_WORKER_HMAC_PEPPER,
} from '../src/legacyCrypto.js';

const SAFE_KEY_RE = /^[a-zA-Z0-9._/-]{1,256}$/;
export const PRESIGN_TTL_MS = 5 * 60 * 1000;
export const DEFAULT_MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
export const MAX_SINGLE_PUT_BYTES = 21 * 1024 * 1024; // 20 MB file + VLT3 header/framing headroom
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const SYSTEM_STATE_KEY = LEGACY_WORKER_SYSTEM_STATE_KEY;
const RATE_WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILED_ATTEMPTS = 5;
const MAX_IP_FAILED_ATTEMPTS = 30;
const JWT_CACHE_TTL_MS = 60 * 1000;
const JWT_CACHE_MAX_ENTRIES = 500;
const USER_RATE_LIMIT_MAX_DEFAULT = 240;
const USER_RATE_LIMIT_WINDOW_MS_DEFAULT = 60 * 1000;

const jwtCache = new Map(); // sha256(jwt) -> { user, expiresAt }
const userRateBuckets = new Map(); // userId -> number[] timestamps

export function clearJwtCache() {
  jwtCache.clear();
}

export function clearUserRateLimitCache() {
  userRateBuckets.clear();
}

export function isValidR2Key(key) {
  if (typeof key !== 'string' || !SAFE_KEY_RE.test(key)) return false;
  if (
    key.startsWith('/') ||
    key.endsWith('/') ||
    key.includes('..') ||
    key.includes('//') ||
    key.startsWith('_system/')
  ) {
    return false;
  }
  return true;
}

/**
 * Legacy static shared-token auth has been removed for security.
 * All storage and API requests MUST authenticate with a verified Supabase user JWT.
 */
export function isAuthorizedWorkerRequest() {
  return false;
}

export function validateScopedLink({ linkKey, requestKey, expiresAt, contentLength, maxBytes = DEFAULT_MAX_UPLOAD_BYTES, nowMs = Date.now() }) {
  if (!linkKey || linkKey !== requestKey) return { ok: false, status: 403, error: 'Link is valid for one file only.' };
  if (!expiresAt || nowMs > expiresAt) return { ok: false, status: 403, error: 'Link expired (5-minute limit).' };
  if (typeof contentLength === 'number' && contentLength > maxBytes) {
    return { ok: false, status: 413, error: 'File exceeds size limit.' };
  }
  return { ok: true, status: 200 };
}

export function normalizeCode(raw) {
  return String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function generateUnambiguousCode(prefix) {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let raw = '';
  for (let i = 0; i < 8; i += 1) {
    raw += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return `${prefix}-${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
}

async function hmacCodeHash(normalizedCode, secret) {
  const enc = new TextEncoder();
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret || LEGACY_WORKER_CODE_PEPPER),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', cryptoKey, enc.encode(normalizedCode));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(text) {
  const dig = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text || '')));
  return [...new Uint8Array(dig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const ALLOWED_LOCAL_ORIGINS = new Set([
  'https://localhost',
  'capacitor://localhost',
  'http://localhost:5173',
  'http://localhost',
]);

export function getAllowedOrigins(env) {
  const allowed = new Set(ALLOWED_LOCAL_ORIGINS);
  if (env?.ALLOWED_ORIGIN) {
    const single = String(env.ALLOWED_ORIGIN).trim();
    if (single && single !== '*') allowed.add(single);
  }
  if (env?.ALLOWED_ORIGINS) {
    for (const raw of String(env.ALLOWED_ORIGINS).split(',')) {
      const trimmed = raw.trim();
      if (trimmed && trimmed !== '*') allowed.add(trimmed);
    }
  }
  return allowed;
}

export function getCorsHeaders(env, request) {
  const reqOrigin = request?.headers?.get?.('Origin') || '';
  const allowed = getAllowedOrigins(env);
  const headers = {
    'Access-Control-Allow-Methods': 'GET, PUT, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Device-Id',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
  if (reqOrigin && allowed.has(reqOrigin)) {
    headers['Access-Control-Allow-Origin'] = reqOrigin;
  }
  return headers;
}

function jsonResponse(data, status = 200, env = {}, request = null, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...getCorsHeaders(env, request), ...extraHeaders },
  });
}

export function checkPerUserRateLimit(userId, env = {}, nowMs = Date.now()) {
  const maxReqs = Math.max(1, Number(env?.USER_RATE_LIMIT_MAX || USER_RATE_LIMIT_MAX_DEFAULT));
  const windowMs = Math.max(1000, Number(env?.USER_RATE_LIMIT_WINDOW_MS || USER_RATE_LIMIT_WINDOW_MS_DEFAULT));
  const cutoff = nowMs - windowMs;
  const list = (userRateBuckets.get(userId) || []).filter((ts) => ts > cutoff);
  if (list.length >= maxReqs) {
    userRateBuckets.set(userId, list);
    const retryAfterSec = Math.max(1, Math.ceil((list[0] + windowMs - nowMs) / 1000));
    return { allowed: false, retryAfterSec };
  }
  list.push(nowMs);
  userRateBuckets.set(userId, list);
  if (userRateBuckets.size > 5000) {
    const firstKey = userRateBuckets.keys().next().value;
    if (firstKey) userRateBuckets.delete(firstKey);
  }
  return { allowed: true, retryAfterSec: 0 };
}

async function verifySupabaseJwt(request, env) {
  const auth = request.headers.get('Authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token) return null;
  // Must be a 3-part JWT; reject legacy static bearer tokens immediately
  if (token.split('.').length !== 3) return null;

  const cacheKey = await sha256Hex(token);
  const cached = jwtCache.get(cacheKey);
  const now = Date.now();
  if (cached && cached.expiresAt > now) {
    return cached.user;
  }

  let user = null;
  if (typeof env?.verifyJwtFn === 'function') {
    // Optional JWKS / local verifier hook
    user = await env.verifyJwtFn(token);
  } else if (typeof env?.verifyUserFn === 'function') {
    user = await env.verifyUserFn(token);
  } else {
    if (!env?.SUPABASE_URL || !env?.SUPABASE_ANON_KEY) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      const res = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, {
        headers: {
          apikey: env.SUPABASE_ANON_KEY,
          Authorization: `Bearer ${token}`,
        },
        signal: controller.signal,
      });
      if (res.ok) {
        user = await res.json();
      }
    } catch {
      user = null;
    } finally {
      clearTimeout(timer);
    }
  }

  if (!user?.id) return null;
  const normalized = { id: String(user.id), email: String(user.email || '') };
  if (jwtCache.size >= JWT_CACHE_MAX_ENTRIES) {
    const firstKey = jwtCache.keys().next().value;
    if (firstKey) jwtCache.delete(firstKey);
  }
  jwtCache.set(cacheKey, { user: normalized, expiresAt: now + JWT_CACHE_TTL_MS });
  return normalized;
}

function createEmptyState() {
  return {
    devices: [],
    vaultItems: [],
    transferCommands: [],
    familyGroups: [],
    familyGroupMembers: [],
    familyGroupCodes: [],
    familyAlbumItems: [],
    familyLaptops: [],
    familyLaptopCodes: [],
    familyLaptopMembers: [],
    joinAttempts: [],
    accountRecovery: {},
  };
}

async function loadSystemState(bucket) {
  const obj = await bucket.get(SYSTEM_STATE_KEY);
  if (!obj) return createEmptyState();
  try {
    const parsed = JSON.parse(await obj.text());
    return { ...createEmptyState(), ...parsed };
  } catch {
    return createEmptyState();
  }
}

async function saveSystemState(bucket, state) {
  await bucket.put(SYSTEM_STATE_KEY, JSON.stringify(state), {
    httpMetadata: { contentType: 'application/json' },
  });
}

/**
 * Extension point for future family laptop delegated read access to `u/<member_id>/...`.
 * Currently denies cross-user access on `u/...` until the family laptop sync prompt fills this in.
 */
export function authorizeFamilyLaptopAccess({ state, userId, targetUserId, key, mode }) {
  if (!state || !userId || !targetUserId || mode !== 'read') return false;
  // Legacy `users/<uid>/...` path supports active family laptop read-only sync
  if (key.startsWith('users/')) {
    const ownedLaptopIds = new Set(
      (state.familyLaptops || []).filter((l) => l.owner_id === userId).map((l) => l.id)
    );
    return (state.familyLaptopMembers || []).some(
      (m) => ownedLaptopIds.has(m.laptop_id) && m.user_id === targetUserId && m.status === 'active'
    );
  }
  // Future prompt hook: enable delegated family-laptop reads for `u/<targetUserId>/...` here.
  return false;
}

/**
 * Enforce R2 object key authorization when called with a verified Supabase user JWT.
 * - u/<user_id>/... : owner-only read, write, and delete (with family-laptop extension point).
 * - users/<user_id>/... : legacy personal namespace (owner-only write/delete; family-laptop read).
 * - groups/<groupId>/... : active family group members/owner only.
 * Any key outside the caller's authorized namespace is rejected with 403.
 */
export function canAccessObjectKey({ state, userId, key, mode = 'read' }) {
  if (!userId || typeof key !== 'string') return false;
  if (key.startsWith('u/')) {
    const parts = key.split('/');
    const targetUid = parts[1];
    if (!targetUid || parts.length < 3 || !parts[2]) return false;
    if (targetUid === userId) return true;
    return authorizeFamilyLaptopAccess({ state, userId, targetUserId: targetUid, key, mode });
  }
  if (key.startsWith('users/')) {
    const parts = key.split('/');
    const targetUid = parts[1];
    if (!targetUid || parts.length < 3 || !parts[2]) return false;
    if (targetUid === userId) return true;
    return authorizeFamilyLaptopAccess({ state, userId, targetUserId: targetUid, key, mode });
  }
  if (key.startsWith('groups/')) {
    const parts = key.split('/');
    const groupId = parts[1];
    if (!groupId || parts.length < 3 || !parts[2]) return false;
    const isOwner = (state?.familyGroups || []).some((g) => g.id === groupId && g.owner_id === userId);
    const isActiveMember = (state?.familyGroupMembers || []).some(
      (m) => m.group_id === groupId && m.user_id === userId && m.status === 'active'
    );
    return isOwner || isActiveMember;
  }
  return false;
}

function checkRateLimit(state, userId, ipHash, nowMs) {
  const windowFails = state.joinAttempts.filter(
    (a) => !a.success && nowMs - new Date(a.created_at).getTime() < RATE_WINDOW_MS
  );
  const userFails = windowFails.filter((a) => a.user_id === userId);
  const ipFails = ipHash ? windowFails.filter((a) => a.ip_hash === ipHash) : [];
  const blockingFails =
    userFails.length >= MAX_FAILED_ATTEMPTS
      ? userFails
      : ipFails.length >= MAX_IP_FAILED_ATTEMPTS
      ? ipFails
      : null;
  if (blockingFails) {
    const oldestMs = Math.min(...blockingFails.map((a) => new Date(a.created_at).getTime()));
    const waitMins = Math.max(1, Math.ceil((oldestMs + RATE_WINDOW_MS - nowMs) / 60000));
    return { allowed: false, waitMins, message: `Too many tries. Please wait ${waitMins} minutes.` };
  }
  return { allowed: true };
}

function logJoinAttempt(state, { userId, ipHash, kind, success, reason }) {
  state.joinAttempts.push({
    id: crypto.randomUUID(),
    user_id: userId,
    ip_hash: ipHash || null,
    kind,
    success: Boolean(success),
    reason,
    created_at: new Date().toISOString(),
  });
  if (state.joinAttempts.length > 2000) {
    state.joinAttempts = state.joinAttempts.slice(-2000);
  }
}

async function handleRpc(action, body, user, request, env) {
  const bucket = env.VAULT_BUCKET;
  const state = await loadSystemState(bucket);
  const nowMs = Number(body?._testNowMs || Date.now());
  const nowIso = new Date(nowMs).toISOString();
  const rawIp = request.headers.get('CF-Connecting-IP') || body?._testIp || '0.0.0.0';
  const ipHash = await sha256Hex(rawIp);
  const hmacSecret = env.CODE_HMAC_SECRET || env.WORKER_AUTH_TOKEN || LEGACY_WORKER_HMAC_PEPPER;

  if (action === 'connection_check') {
    const myDevices = state.devices.filter((d) => d.user_id === user.id && !d.revoked);
    return {
      ok: true,
      signedIn: true,
      serverReachable: true,
      cloudStorageReachable: Boolean(bucket),
      deviceRegistered: myDevices.length > 0,
      userId: user.id,
    };
  }

  if (action === 'register_device') {
    const id = String(body.id || '').trim();
    if (!id) return { ok: false, error: 'Missing device id' };
    const idx = state.devices.findIndex((d) => d.id === id && d.user_id === user.id);
    const rec = {
      id,
      user_id: user.id,
      name: String(body.name || 'Device').trim(),
      type: ['web', 'phone', 'host', 'laptop'].includes(body.type) ? body.type : 'phone',
      public_key: String(body.public_key || ''),
      sign_public_key: body.sign_public_key || null,
      revoked: false,
      last_seen: nowIso,
    };
    if (idx >= 0) state.devices[idx] = { ...state.devices[idx], ...rec };
    else state.devices.push(rec);

    // Also refresh family_laptops heartbeat if this device is a registered family laptop
    for (const fl of state.familyLaptops) {
      if (fl.owner_id === user.id && fl.device_id === id) {
        fl.last_heartbeat = nowIso;
        if (typeof body.free_disk_bytes === 'number') fl.free_disk_bytes = body.free_disk_bytes;
        if (typeof body.has_backup_drive === 'boolean') fl.has_backup_drive = body.has_backup_drive;
      }
    }
    await saveSystemState(bucket, state);
    return { ok: true, device: rec };
  }

  if (action === 'list_devices') {
    return { ok: true, devices: state.devices.filter((d) => d.user_id === user.id && !d.revoked) };
  }

  if (action === 'upsert_vault_item') {
    const item = body.item || {};
    if (!item.id || !item.sha256) return { ok: false, error: 'Missing item id or sha256' };

    // Quota check if targeting a family laptop
    if (item.family_laptop_id) {
      const mem = state.familyLaptopMembers.find(
        (m) => m.laptop_id === item.family_laptop_id && m.user_id === user.id && m.status === 'active'
      );
      const lap = state.familyLaptops.find((l) => l.id === item.family_laptop_id);
      if (!mem || !lap) {
        return { ok: false, reason: 'not_active_member', message: 'Your phone is not connected to that family laptop.' };
      }
      const sizeBytes = Number(item.size_bytes || 0);
      if (mem.quota_bytes !== null && mem.quota_bytes !== undefined && mem.used_bytes + sizeBytes > mem.quota_bytes) {
        return {
          ok: false,
          quotaExceeded: true,
          message: `The family laptop is full. Ask ${lap.owner_name} to make more room.`,
        };
      }
      mem.used_bytes += sizeBytes;
      mem.last_backup_at = nowIso;
    }

    const row = {
      id: item.id,
      user_id: user.id,
      user_name: item.user_name || user.email?.split('@')[0] || 'Member',
      sha256: item.sha256,
      size_bytes: Number(item.size_bytes || 0),
      storage_status: item.storage_status || 'vault only',
      destination: item.destination || 'personal',
      family_laptop_id: item.family_laptop_id || null,
      r2_key: item.r2_key || null,
      r2_thumb_key: item.r2_thumb_key || null,
      encrypted_metadata: item.encrypted_metadata || '{}',
      created_at: nowIso,
    };
    const idx = state.vaultItems.findIndex((x) => x.id === row.id && x.user_id === user.id);
    if (idx >= 0) state.vaultItems[idx] = { ...state.vaultItems[idx], ...row };
    else state.vaultItems.push(row);
    await saveSystemState(bucket, state);
    return { ok: true, item: row };
  }

  if (action === 'list_vault_items') {
    const ownItems = state.vaultItems.filter((x) => x.user_id === user.id);
    // If caller owns a family laptop, include encrypted blob index ONLY for active members of that laptop
    const ownedLaptopIds = new Set(state.familyLaptops.filter((l) => l.owner_id === user.id).map((l) => l.id));
    const activePairs = new Set(
      state.familyLaptopMembers
        .filter((m) => ownedLaptopIds.has(m.laptop_id) && m.status === 'active')
        .map((m) => `${m.laptop_id}:${m.user_id}`)
    );
    const memberEncryptedItems = state.vaultItems
      .filter((x) => x.family_laptop_id && activePairs.has(`${x.family_laptop_id}:${x.user_id}`) && x.user_id !== user.id)
      .map((x) => ({
        id: x.id,
        user_id: x.user_id,
        user_name: x.user_name || 'Member',
        sha256: x.sha256,
        size_bytes: x.size_bytes,
        storage_status: x.storage_status,
        family_laptop_id: x.family_laptop_id,
        r2_key: x.r2_key,
        lockedOnly: true,
        created_at: x.created_at,
      }));
    return { ok: true, ownItems, memberEncryptedItems };
  }

  if (action === 'confirm_vault_item') {
    const item = state.vaultItems.find((x) => x.id === body.item_id);
    if (!item) return { ok: false, error: 'Item not found' };
    const isOwner = item.user_id === user.id;
    const isFamilyLaptopOwner =
      item.family_laptop_id &&
      state.familyLaptops.some((l) => l.id === item.family_laptop_id && l.owner_id === user.id);
    if (!isOwner && !isFamilyLaptopOwner) return { ok: false, error: 'Forbidden' };
    if (body.verified_sha256 && body.verified_sha256 !== item.sha256) {
      return { ok: false, error: 'Integrity check failed' };
    }
    item.storage_status = 'vault and host';
    item.confirmed_at = nowIso;
    await saveSystemState(bucket, state);
    return { ok: true, item };
  }

  if (action === 'send_transfer_command') {
    const cmd = {
      id: crypto.randomUUID(),
      user_id: user.id,
      target_laptop_id: body.target_laptop_id || null,
      action: body.command_action || 'transfer_now',
      item_ids: Array.isArray(body.item_ids) ? body.item_ids : [],
      status: body.host_online ? 'started' : 'waiting',
      created_at: nowIso,
    };
    state.transferCommands.push(cmd);
    if (state.transferCommands.length > 500) state.transferCommands = state.transferCommands.slice(-500);
    await saveSystemState(bucket, state);
    return { ok: true, command: cmd };
  }

  // ==================== FAMILY GROUP (FAM-XXXX-YYYY) ====================
  if (action === 'create_family_group') {
    const requestedId = typeof body.id === 'string' && body.id.trim() ? body.id.trim() : crypto.randomUUID();
    const existingIdx = state.familyGroups.findIndex((g) => g.id === requestedId && g.owner_id === user.id);
    const group = {
      id: requestedId,
      owner_id: user.id,
      owner_name: String(body.owner_name || user.email?.split('@')[0] || 'Owner').trim(),
      name: String(body.name || 'Our Family').trim(),
      require_approval: body.require_approval !== false,
      key_version: 1,
      created_at: nowIso,
    };
    if (existingIdx >= 0) state.familyGroups[existingIdx] = group;
    else state.familyGroups.push(group);
    state.familyGroupMembers.push({
      id: crypto.randomUUID(),
      group_id: group.id,
      user_id: user.id,
      role: 'owner',
      status: 'active',
      display_name: group.owner_name,
      public_key: body.public_key || null,
      wrapped_group_key: body.wrapped_group_key || null,
      key_version: 1,
      auto_share_new: false,
      created_at: nowIso,
      updated_at: nowIso,
    });
    await saveSystemState(bucket, state);
    return { ok: true, group_id: group.id, group };
  }

  if (action === 'create_group_code') {
    const group = state.familyGroups.find((g) => g.id === body.group_id && g.owner_id === user.id);
    if (!group) return { ok: false, message: 'Only the family group owner can make a code.' };
    for (const c of state.familyGroupCodes) {
      if (c.group_id === group.id && !c.revoked_at) c.revoked_at = nowIso;
    }
    const plainCode = generateUnambiguousCode('FAM');
    const codeHash = await hmacCodeHash(normalizeCode(plainCode), hmacSecret);
    const ttlSec = Math.max(1, Number(body.ttl_seconds ?? 7 * 86400));
    const maxUses = Math.max(1, Number(body.max_uses ?? 10));
    const expiresAt = new Date(nowMs + ttlSec * 1000).toISOString();
    state.familyGroupCodes.push({
      id: crypto.randomUUID(),
      group_id: group.id,
      code_hash: codeHash,
      expires_at: expiresAt,
      max_uses: maxUses,
      use_count: 0,
      revoked_at: null,
      created_at: nowIso,
    });
    await saveSystemState(bucket, state);
    return { ok: true, code: plainCode, expires_at: expiresAt, max_uses: maxUses };
  }

  if (action === 'redeem_group_code') {
    const norm = normalizeCode(body.code);
    if (norm.startsWith('LAP')) {
      return { ok: false, reason: 'wrong_code_type_laptop', message: 'That is a laptop code. Use Join a family laptop instead.' };
    }
    const rl = checkRateLimit(state, user.id, ipHash, nowMs);
    if (!rl.allowed) return { ok: false, reason: 'rate_limited', message: rl.message };

    const hash = await hmacCodeHash(norm, hmacSecret);
    const codeRow = state.familyGroupCodes.find((c) => c.code_hash === hash);
    if (!codeRow) {
      logJoinAttempt(state, { userId: user.id, ipHash, kind: 'group', success: false, reason: 'invalid_code' });
      await saveSystemState(bucket, state);
      return { ok: false, reason: 'invalid_code', message: 'That code did not work. Check it and try again.' };
    }
    if (codeRow.revoked_at) {
      logJoinAttempt(state, { userId: user.id, ipHash, kind: 'group', success: false, reason: 'revoked' });
      await saveSystemState(bucket, state);
      return { ok: false, reason: 'revoked', message: 'This code was turned off. Ask for a new one.' };
    }
    if (nowMs > new Date(codeRow.expires_at).getTime()) {
      logJoinAttempt(state, { userId: user.id, ipHash, kind: 'group', success: false, reason: 'expired' });
      await saveSystemState(bucket, state);
      return { ok: false, reason: 'expired', message: 'This code has expired. Ask for a new one.' };
    }
    const group = state.familyGroups.find((g) => g.id === codeRow.group_id);
    const existing = state.familyGroupMembers.find((m) => m.group_id === group.id && m.user_id === user.id);
    if (existing && (existing.status === 'active' || existing.status === 'pending')) {
      return {
        ok: false,
        reason: 'already_joined',
        message: existing.status === 'active' ? 'You already joined this group.' : `Waiting for ${group.owner_name} to allow you.`,
      };
    }
    if (codeRow.use_count >= codeRow.max_uses) {
      logJoinAttempt(state, { userId: user.id, ipHash, kind: 'group', success: false, reason: 'max_uses' });
      await saveSystemState(bucket, state);
      return { ok: false, reason: 'max_uses', message: 'This code is full. Ask for a new one.' };
    }

    codeRow.use_count += 1;
    const nextStatus = group.require_approval ? 'pending' : 'active';
    const displayName = String(body.display_name || user.email?.split('@')[0] || 'Family member').trim();
    if (existing) {
      existing.status = nextStatus;
      existing.display_name = displayName;
      existing.public_key = body.public_key || existing.public_key;
      existing.updated_at = nowIso;
    } else {
      state.familyGroupMembers.push({
        id: crypto.randomUUID(),
        group_id: group.id,
        user_id: user.id,
        role: 'member',
        status: nextStatus,
        display_name: displayName,
        public_key: body.public_key || null,
        wrapped_group_key: null,
        key_version: group.key_version,
        auto_share_new: false,
        created_at: nowIso,
        updated_at: nowIso,
      });
    }
    logJoinAttempt(state, { userId: user.id, ipHash, kind: 'group', success: true, reason: 'ok' });
    await saveSystemState(bucket, state);
    return {
      ok: true,
      status: nextStatus,
      group_id: group.id,
      group_name: group.name,
      owner_name: group.owner_name,
      message: nextStatus === 'pending' ? `Waiting for ${group.owner_name} to allow you.` : "You're in",
    };
  }

  if (action === 'approve_group_member') {
    const group = state.familyGroups.find((g) => g.id === body.group_id && g.owner_id === user.id);
    if (!group) return { ok: false, message: 'Only the owner can approve members.' };
    const mem = state.familyGroupMembers.find((m) => m.group_id === group.id && m.user_id === body.member_user_id);
    if (!mem) return { ok: false, message: 'Request not found.' };
    mem.status = 'active';
    if (body.wrapped_group_key) mem.wrapped_group_key = body.wrapped_group_key;
    mem.key_version = group.key_version;
    mem.updated_at = nowIso;
    await saveSystemState(bucket, state);
    return { ok: true, status: 'active', member: mem };
  }

  if (action === 'decline_group_member') {
    const group = state.familyGroups.find((g) => g.id === body.group_id && g.owner_id === user.id);
    if (!group) return { ok: false, message: 'Only the owner can decline members.' };
    const mem = state.familyGroupMembers.find((m) => m.group_id === group.id && m.user_id === body.member_user_id);
    if (!mem) return { ok: false, message: 'Request not found.' };
    mem.status = 'declined';
    mem.updated_at = nowIso;
    await saveSystemState(bucket, state);
    return { ok: true, status: 'declined' };
  }

  if (action === 'remove_group_member') {
    const group = state.familyGroups.find((g) => g.id === body.group_id && g.owner_id === user.id);
    if (!group) return { ok: false, message: 'Only the owner can remove members.' };
    const mem = state.familyGroupMembers.find((m) => m.group_id === group.id && m.user_id === body.member_user_id);
    if (!mem) return { ok: false, message: 'Member not found.' };
    mem.status = 'removed';
    mem.wrapped_group_key = null;
    mem.updated_at = nowIso;
    group.key_version += 1;
    // Update active members' wrapped keys if rotated keys provided
    if (body.rotated_wrapped_keys && typeof body.rotated_wrapped_keys === 'object') {
      for (const [uid, wk] of Object.entries(body.rotated_wrapped_keys)) {
        const peer = state.familyGroupMembers.find((m) => m.group_id === group.id && m.user_id === uid && m.status === 'active');
        if (peer) {
          peer.wrapped_group_key = wk;
          peer.key_version = group.key_version;
        }
      }
    }
    await saveSystemState(bucket, state);
    return { ok: true, status: 'removed', new_key_version: group.key_version };
  }

  if (action === 'leave_group') {
    const group = state.familyGroups.find((g) => g.id === body.group_id);
    const mem = state.familyGroupMembers.find((m) => m.group_id === body.group_id && m.user_id === user.id);
    if (!group || !mem) return { ok: false, message: 'Group membership not found.' };
    mem.status = 'removed';
    mem.wrapped_group_key = null;
    mem.updated_at = nowIso;
    group.key_version += 1;
    await saveSystemState(bucket, state);
    return { ok: true, status: 'left', new_key_version: group.key_version };
  }

  if (action === 'update_group_member_prefs') {
    const mem = state.familyGroupMembers.find((m) => m.group_id === body.group_id && m.user_id === user.id && m.status === 'active');
    if (!mem) return { ok: false, message: 'Not an active group member.' };
    if (typeof body.auto_share_new === 'boolean') mem.auto_share_new = body.auto_share_new;
    if (body.public_key) mem.public_key = body.public_key;
    await saveSystemState(bucket, state);
    return { ok: true, member: mem };
  }

  if (action === 'add_family_album_item') {
    const isMember =
      state.familyGroups.some((g) => g.id === body.group_id && g.owner_id === user.id) ||
      state.familyGroupMembers.some((m) => m.group_id === body.group_id && m.user_id === user.id && m.status === 'active');
    if (!isMember) return { ok: false, message: 'Forbidden: not an active family group member.' };
    const group = state.familyGroups.find((g) => g.id === body.group_id);
    const item = {
      id: body.id || `alb-${crypto.randomUUID()}`,
      group_id: body.group_id,
      added_by: user.id,
      key_version: Number(body.key_version || group?.key_version || 1),
      r2_preview_key: body.r2_preview_key,
      r2_original_key: body.r2_original_key || null,
      sha256: body.sha256,
      size_bytes: Number(body.size_bytes || 0),
      encrypted_metadata: body.encrypted_metadata || '{}',
      created_at: nowIso,
    };
    state.familyAlbumItems.push(item);
    await saveSystemState(bucket, state);
    return { ok: true, item };
  }

  if (action === 'list_family_album_items') {
    const isMember =
      state.familyGroups.some((g) => g.id === body.group_id && g.owner_id === user.id) ||
      state.familyGroupMembers.some((m) => m.group_id === body.group_id && m.user_id === user.id && m.status === 'active');
    if (!isMember) return { ok: false, status: 403, message: 'Forbidden: you do not belong to this family group.' };
    return { ok: true, items: state.familyAlbumItems.filter((x) => x.group_id === body.group_id) };
  }

  // ==================== FAMILY LAPTOP (LAP-XXXX-YYYY) ====================
  if (action === 'register_family_laptop') {
    const deviceId = String(body.device_id || '').trim();
    const dev = state.devices.find((d) => d.id === deviceId && d.user_id === user.id && !d.revoked);
    if (!dev || !['host', 'laptop'].includes(dev.type)) {
      return { ok: false, reason: 'not_laptop_device', message: 'Laptop codes can only be made from a signed-in laptop device.' };
    }
    let lap = state.familyLaptops.find((l) => l.owner_id === user.id && l.device_id === deviceId);
    const ownerName = String(body.owner_name || user.email?.split('@')[0] || 'Owner').trim();
    if (lap) {
      lap.name = String(body.name || lap.name).trim();
      if (body.default_quota_bytes !== undefined) lap.default_quota_bytes = body.default_quota_bytes;
      if (typeof body.free_disk_bytes === 'number') lap.free_disk_bytes = body.free_disk_bytes;
      lap.last_heartbeat = nowIso;
    } else {
      lap = {
        id: typeof body.id === 'string' && body.id.trim() ? body.id.trim() : crypto.randomUUID(),
        owner_id: user.id,
        owner_name: ownerName,
        device_id: deviceId,
        name: String(body.name || `${ownerName}'s family laptop`).trim(),
        default_quota_bytes: body.default_quota_bytes === undefined ? 50 * 1024 ** 3 : body.default_quota_bytes,
        free_disk_bytes: typeof body.free_disk_bytes === 'number' ? body.free_disk_bytes : null,
        has_backup_drive: Boolean(body.has_backup_drive),
        last_heartbeat: nowIso,
        created_at: nowIso,
      };
      state.familyLaptops.push(lap);
    }
    await saveSystemState(bucket, state);
    return { ok: true, laptop_id: lap.id, laptop: lap };
  }

  if (action === 'create_laptop_code') {
    const deviceId = String(body.device_id || request.headers.get('X-Device-Id') || '').trim();
    const dev = state.devices.find((d) => d.id === deviceId && d.user_id === user.id && !d.revoked);
    const lap = state.familyLaptops.find((l) => l.id === body.laptop_id && l.owner_id === user.id && l.device_id === deviceId);
    if (!dev || !['host', 'laptop'].includes(dev.type) || !lap) {
      return { ok: false, reason: 'not_laptop_device', message: 'Laptop codes can only be made from the laptop itself.' };
    }
    for (const c of state.familyLaptopCodes) {
      if (c.laptop_id === lap.id && !c.revoked_at) c.revoked_at = nowIso;
    }
    const plainCode = generateUnambiguousCode('LAP');
    const codeHash = await hmacCodeHash(normalizeCode(plainCode), hmacSecret);
    const ttlSec = Math.max(1, Number(body.ttl_seconds ?? 86400));
    const maxUses = Math.max(1, Number(body.max_uses ?? 10));
    const expiresAt = new Date(nowMs + ttlSec * 1000).toISOString();
    state.familyLaptopCodes.push({
      id: crypto.randomUUID(),
      laptop_id: lap.id,
      code_hash: codeHash,
      expires_at: expiresAt,
      max_uses: maxUses,
      use_count: 0,
      revoked_at: null,
      created_at: nowIso,
    });
    await saveSystemState(bucket, state);
    return { ok: true, code: plainCode, expires_at: expiresAt, max_uses: maxUses };
  }

  if (action === 'redeem_laptop_code') {
    const norm = normalizeCode(body.code);
    if (norm.startsWith('FAM')) {
      return { ok: false, reason: 'wrong_code_type_group', message: 'That is a group code. Use Join a family group instead.' };
    }
    const rl = checkRateLimit(state, user.id, ipHash, nowMs);
    if (!rl.allowed) return { ok: false, reason: 'rate_limited', message: rl.message };

    const hash = await hmacCodeHash(norm, hmacSecret);
    const codeRow = state.familyLaptopCodes.find((c) => c.code_hash === hash);
    if (!codeRow) {
      logJoinAttempt(state, { userId: user.id, ipHash, kind: 'laptop', success: false, reason: 'invalid_code' });
      await saveSystemState(bucket, state);
      return { ok: false, reason: 'invalid_code', message: 'That code did not work. Check it and try again.' };
    }
    if (codeRow.revoked_at) {
      logJoinAttempt(state, { userId: user.id, ipHash, kind: 'laptop', success: false, reason: 'revoked' });
      await saveSystemState(bucket, state);
      return { ok: false, reason: 'revoked', message: 'This code was turned off. Ask for a new one.' };
    }
    if (nowMs > new Date(codeRow.expires_at).getTime()) {
      logJoinAttempt(state, { userId: user.id, ipHash, kind: 'laptop', success: false, reason: 'expired' });
      await saveSystemState(bucket, state);
      return { ok: false, reason: 'expired', message: 'This code has expired. Ask for a new one.' };
    }
    const lap = state.familyLaptops.find((l) => l.id === codeRow.laptop_id);
    const existing = state.familyLaptopMembers.find((m) => m.laptop_id === lap.id && m.user_id === user.id);
    if (existing && (existing.status === 'active' || existing.status === 'pending')) {
      return {
        ok: false,
        reason: 'already_joined',
        message: existing.status === 'active' ? 'You already joined this group.' : `Waiting for ${lap.owner_name} to allow you.`,
      };
    }
    if (codeRow.use_count >= codeRow.max_uses) {
      logJoinAttempt(state, { userId: user.id, ipHash, kind: 'laptop', success: false, reason: 'max_uses' });
      await saveSystemState(bucket, state);
      return { ok: false, reason: 'max_uses', message: 'This code is full. Ask for a new one.' };
    }

    codeRow.use_count += 1;
    const displayName = String(body.display_name || user.email?.split('@')[0] || 'Family phone').trim();
    if (existing) {
      existing.status = 'pending';
      existing.display_name = displayName;
      existing.updated_at = nowIso;
    } else {
      state.familyLaptopMembers.push({
        id: crypto.randomUUID(),
        laptop_id: lap.id,
        user_id: user.id,
        status: 'pending',
        quota_bytes: lap.default_quota_bytes,
        used_bytes: 0,
        last_backup_at: null,
        removed_at: null,
        display_name: displayName,
        created_at: nowIso,
        updated_at: nowIso,
      });
    }
    logJoinAttempt(state, { userId: user.id, ipHash, kind: 'laptop', success: true, reason: 'ok' });
    await saveSystemState(bucket, state);
    return {
      ok: true,
      status: 'pending',
      laptop_id: lap.id,
      laptop_name: lap.name,
      owner_name: lap.owner_name,
      message: `Waiting for ${lap.owner_name} to allow you.`,
    };
  }

  if (action === 'approve_laptop_member') {
    const lap = state.familyLaptops.find((l) => l.id === body.laptop_id && l.owner_id === user.id);
    if (!lap) return { ok: false, message: 'Only the family laptop owner can allow phones.' };
    const mem = state.familyLaptopMembers.find((m) => m.laptop_id === lap.id && m.user_id === body.member_user_id);
    if (!mem) return { ok: false, message: 'Request not found.' };
    mem.status = 'active';
    mem.updated_at = nowIso;
    await saveSystemState(bucket, state);
    return { ok: true, status: 'active', member: mem };
  }

  if (action === 'decline_laptop_member') {
    const lap = state.familyLaptops.find((l) => l.id === body.laptop_id && l.owner_id === user.id);
    if (!lap) return { ok: false, message: 'Only the family laptop owner can decline phones.' };
    const mem = state.familyLaptopMembers.find((m) => m.laptop_id === lap.id && m.user_id === body.member_user_id);
    if (!mem) return { ok: false, message: 'Request not found.' };
    mem.status = 'declined';
    mem.updated_at = nowIso;
    await saveSystemState(bucket, state);
    return { ok: true, status: 'declined' };
  }

  if (action === 'remove_laptop_member') {
    const lap = state.familyLaptops.find((l) => l.id === body.laptop_id && l.owner_id === user.id);
    if (!lap) return { ok: false, message: 'Only the family laptop owner can remove phones.' };
    const mem = state.familyLaptopMembers.find((m) => m.laptop_id === lap.id && m.user_id === body.member_user_id);
    if (!mem) return { ok: false, message: 'Member not found.' };
    mem.status = 'removed';
    mem.removed_at = nowIso;
    mem.updated_at = nowIso;
    await saveSystemState(bucket, state);
    return { ok: true, status: 'removed', keep_days: 30 };
  }

  if (action === 'leave_family_laptop') {
    const mem = state.familyLaptopMembers.find((m) => m.laptop_id === body.laptop_id && m.user_id === user.id);
    if (!mem) return { ok: false, message: 'Connection not found.' };
    mem.status = 'removed';
    mem.removed_at = nowIso;
    mem.updated_at = nowIso;
    await saveSystemState(bucket, state);
    return { ok: true, status: 'removed', keep_days: 30 };
  }

  if (action === 'update_laptop_member_quota') {
    const lap = state.familyLaptops.find((l) => l.id === body.laptop_id && l.owner_id === user.id);
    if (!lap) return { ok: false, message: 'Only the family laptop owner can change storage limits.' };
    const mem = state.familyLaptopMembers.find((m) => m.laptop_id === lap.id && m.user_id === body.member_user_id);
    if (!mem) return { ok: false, message: 'Member not found.' };
    mem.quota_bytes = body.quota_bytes === null ? null : Number(body.quota_bytes);
    mem.updated_at = nowIso;
    await saveSystemState(bucket, state);
    return { ok: true, member: mem };
  }

  if (action === 'get_my_family_state') {
    // Strictly RLS-filtered view: ONLY groups and laptops where caller is owner or member!
    const myGroupMemberships = state.familyGroupMembers.filter((m) => m.user_id === user.id);
    const visibleGroupIds = new Set([
      ...state.familyGroups.filter((g) => g.owner_id === user.id).map((g) => g.id),
      ...myGroupMemberships.filter((m) => m.status === 'active' || m.status === 'pending' || m.status === 'declined').map((m) => m.group_id),
    ]);
    const activeGroupIds = new Set([
      ...state.familyGroups.filter((g) => g.owner_id === user.id).map((g) => g.id),
      ...myGroupMemberships.filter((m) => m.status === 'active').map((m) => m.group_id),
    ]);

    const groups = state.familyGroups
      .filter((g) => visibleGroupIds.has(g.id))
      .map((g) => {
        const myMem = myGroupMemberships.find((m) => m.group_id === g.id);
        const canSeePeers = g.owner_id === user.id || myMem?.status === 'active';
        const members = canSeePeers
          ? state.familyGroupMembers
              .filter((m) => m.group_id === g.id && m.status !== 'removed')
              .map((m) => ({
                id: m.id,
                user_id: m.user_id,
                role: m.role,
                status: m.status,
                display_name: m.display_name,
                public_key: m.public_key,
                wrapped_group_key: m.user_id === user.id ? m.wrapped_group_key : undefined,
                auto_share_new: m.user_id === user.id ? m.auto_share_new : undefined,
              }))
          : [];
        return {
          ...g,
          my_status: g.owner_id === user.id ? 'active' : myMem?.status || null,
          my_role: g.owner_id === user.id ? 'owner' : 'member',
          my_wrapped_group_key: myMem?.wrapped_group_key || null,
          my_auto_share_new: Boolean(myMem?.auto_share_new),
          members,
          album_count: activeGroupIds.has(g.id) ? state.familyAlbumItems.filter((a) => a.group_id === g.id).length : 0,
        };
      });

    const myLaptopMemberships = state.familyLaptopMembers.filter((m) => m.user_id === user.id);
    const visibleLaptopIds = new Set([
      ...state.familyLaptops.filter((l) => l.owner_id === user.id).map((l) => l.id),
      ...myLaptopMemberships.map((m) => m.laptop_id),
    ]);
    const laptops = state.familyLaptops
      .filter((l) => visibleLaptopIds.has(l.id))
      .map((l) => {
        const myMem = myLaptopMemberships.find((m) => m.laptop_id === l.id);
        const isOwner = l.owner_id === user.id;
        const members = isOwner
          ? state.familyLaptopMembers.filter((m) => m.laptop_id === l.id)
          : myMem
          ? [myMem]
          : [];
        return {
          ...l,
          my_status: isOwner ? 'owner' : myMem?.status || null,
          my_used_bytes: myMem?.used_bytes || 0,
          my_quota_bytes: myMem?.quota_bytes ?? l.default_quota_bytes,
          my_last_backup_at: myMem?.last_backup_at || null,
          members,
        };
      });

    return { ok: true, groups, laptops };
  }

  return { ok: false, error: `Unknown RPC action: ${action}` };
}

export default {
  async fetch(request, env) {
    const cors = getCorsHeaders(env, request);
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }

    const url = new URL(request.url);

    // Public auth helper endpoints (server-side confirmed Sign Up, Sign In, Forgot-Password Recovery, and Account Deletion)
    if (
      request.method === 'POST' &&
      (url.pathname === '/api/auth/signup' ||
        url.pathname === '/api/auth/signin' ||
        url.pathname === '/api/auth/recover-password' ||
        url.pathname === '/api/auth/save-recovery' ||
        url.pathname === '/api/auth/delete-account')
    ) {
      if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) {
        return jsonResponse({ ok: false, message: 'Cloud login is not configured on the server.' }, 500, env, request);
      }

      // 1. Authenticated Save-Recovery (syncs wrapped_master_key, key_check, recovery_auth_hash to Postgres + Worker)
      if (url.pathname === '/api/auth/save-recovery') {
        const authed = await verifySupabaseJwt(request, env);
        if (!authed) return jsonResponse({ ok: false, message: 'Sign in required.' }, 401, env, request);
        const b = await request.json().catch(() => ({}));
        if (!b.wrapped_master_key || !b.key_check) {
          return jsonResponse({ ok: false, message: 'Missing key backup fields.' }, 400, env, request);
        }
        const state = await loadSystemState(env.VAULT_BUCKET);
        state.accountRecovery = state.accountRecovery || {};
        state.accountRecovery[authed.id] = {
          email: String(authed.email || '').toLowerCase(),
          wrapped_master_key: String(b.wrapped_master_key),
          key_check: String(b.key_check),
          recovery_auth_hash: b.recovery_auth_hash ? String(b.recovery_auth_hash) : state.accountRecovery[authed.id]?.recovery_auth_hash || null,
          updated_at: new Date().toISOString(),
        };
        await saveSystemState(env.VAULT_BUCKET, state);

        if (env.SUPABASE_SERVICE_ROLE_KEY) {
          await fetch(`${env.SUPABASE_URL}/rest/v1/vault_accounts`, {
            method: 'POST',
            headers: {
              apikey: env.SUPABASE_SERVICE_ROLE_KEY,
              Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
              'Content-Type': 'application/json',
              Prefer: 'resolution=merge-duplicates',
            },
            body: JSON.stringify({
              user_id: authed.id,
              wrapped_master_key: String(b.wrapped_master_key),
              key_check: String(b.key_check),
              updated_at: new Date().toISOString(),
            }),
          }).catch(() => {});
        }
        return jsonResponse({ ok: true }, 200, env, request);
      }

      // 2. Authenticated Full Account & Data Deletion (R2 objects + Worker state + Supabase Auth + Postgres CASCADE)
      if (url.pathname === '/api/auth/delete-account') {
        const authed = await verifySupabaseJwt(request, env);
        if (!authed) return jsonResponse({ ok: false, message: 'Sign in required to delete your account.' }, 401, env, request);

        let r2Deleted = 0;
        if (env.VAULT_BUCKET?.list) {
          for (const prefix of [`u/${authed.id}/`, `users/${authed.id}/`]) {
            let cursor;
            do {
              const listed = await env.VAULT_BUCKET.list({ prefix, cursor });
              const keys = (listed.objects || []).map((o) => o.key);
              for (const k of keys) {
                await env.VAULT_BUCKET.delete(k);
                r2Deleted += 1;
              }
              cursor = listed.truncated ? listed.cursor : undefined;
            } while (cursor);
          }
        }

        const state = await loadSystemState(env.VAULT_BUCKET);
        state.devices = (state.devices || []).filter((d) => d.user_id !== authed.id);
        state.vaultItems = (state.vaultItems || []).filter((x) => x.user_id !== authed.id);
        state.transferCommands = (state.transferCommands || []).filter((c) => c.user_id !== authed.id);
        state.familyGroupMembers = (state.familyGroupMembers || []).filter((m) => m.user_id !== authed.id);
        state.familyGroups = (state.familyGroups || []).filter((g) => g.owner_id !== authed.id);
        state.familyLaptopMembers = (state.familyLaptopMembers || []).filter((m) => m.user_id !== authed.id);
        state.familyLaptops = (state.familyLaptops || []).filter((l) => l.owner_id !== authed.id);
        if (state.accountRecovery) delete state.accountRecovery[authed.id];
        await saveSystemState(env.VAULT_BUCKET, state);

        let authUserDeleted = false;
        if (env.SUPABASE_SERVICE_ROLE_KEY) {
          // Delete Postgres rows explicitly + delete auth.users (which also cascades all FK tables)
          for (const tbl of ['vault_items', 'devices', 'vault_accounts']) {
            await fetch(`${env.SUPABASE_URL}/rest/v1/${tbl}?user_id=eq.${encodeURIComponent(authed.id)}`, {
              method: 'DELETE',
              headers: {
                apikey: env.SUPABASE_SERVICE_ROLE_KEY,
                Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
              },
            }).catch(() => {});
          }
          const delAuth = await fetch(`${env.SUPABASE_URL}/auth/v1/admin/users/${authed.id}`, {
            method: 'DELETE',
            headers: {
              apikey: env.SUPABASE_SERVICE_ROLE_KEY,
              Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
            },
          });
          authUserDeleted = delAuth.ok;
        }
        return jsonResponse({ ok: true, r2Deleted, authUserDeleted }, 200, env, request);
      }

      const body = await request.json().catch(() => ({}));
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || body.new_password || '');
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return jsonResponse({ ok: false, message: 'Enter a valid email address.' }, 400, env, request);
      }
      if (password.length < 6) {
        return jsonResponse({ ok: false, message: 'Choose a password with at least 6 characters.' }, 400, env, request);
      }

      const findUserByEmail = async () => {
        if (!env.SUPABASE_SERVICE_ROLE_KEY) return null;
        const listRes = await fetch(`${env.SUPABASE_URL}/auth/v1/admin/users?page=1&per_page=200`, {
          headers: {
            apikey: env.SUPABASE_SERVICE_ROLE_KEY,
            Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
          },
        });
        const listData = await listRes.json().catch(() => ({}));
        return (listData.users || []).find((u) => String(u.email || '').toLowerCase() === email) || null;
      };

      const signInDirect = async (pw = password) => {
        const tokenRes = await fetch(`${env.SUPABASE_URL}/auth/v1/token?grant_type=password`, {
          method: 'POST',
          headers: { apikey: env.SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password: pw }),
        });
        const tokenData = await tokenRes.json().catch(() => ({}));
        return { ok: tokenRes.ok && Boolean(tokenData.access_token), status: tokenRes.status, data: tokenData };
      };

      const upsertPostgresVaultAccount = async (uid, wrappedMasterKey, keyCheck) => {
        if (!env.SUPABASE_SERVICE_ROLE_KEY || !uid || !wrappedMasterKey || !keyCheck) return;
        await fetch(`${env.SUPABASE_URL}/rest/v1/vault_accounts`, {
          method: 'POST',
          headers: {
            apikey: env.SUPABASE_SERVICE_ROLE_KEY,
            Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
            'Content-Type': 'application/json',
            Prefer: 'resolution=merge-duplicates',
          },
          body: JSON.stringify({
            user_id: uid,
            wrapped_master_key: String(wrappedMasterKey),
            key_check: String(keyCheck),
            updated_at: new Date().toISOString(),
          }),
        }).catch(() => {});
      };

      const fetchPostgresVaultAccount = async (uid) => {
        if (!env.SUPABASE_SERVICE_ROLE_KEY || !uid) return null;
        const r = await fetch(`${env.SUPABASE_URL}/rest/v1/vault_accounts?user_id=eq.${encodeURIComponent(uid)}&select=wrapped_master_key,key_check`, {
          headers: {
            apikey: env.SUPABASE_SERVICE_ROLE_KEY,
            Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
          },
        }).catch(() => null);
        if (!r || !r.ok) return null;
        const rows = await r.json().catch(() => []);
        return rows[0] || null;
      };

      // 3. Forgot Password Recovery using 12 Keys proof (recovery_auth_hash)
      if (url.pathname === '/api/auth/recover-password') {
        const state = await loadSystemState(env.VAULT_BUCKET);
        const nowMs = Date.now();
        const rawIp = request.headers.get('CF-Connecting-IP') || '0.0.0.0';
        const ipHash = await sha256Hex(`recover:${email}:${rawIp}`);
        const rl = checkRateLimit(state, `recover:${email}`, ipHash, nowMs);
        if (!rl.allowed) {
          return jsonResponse({ ok: false, message: rl.message }, 429, env, request);
        }

        const providedHash = String(body.recovery_auth_hash || '').trim().toLowerCase();
        const foundUser = await findUserByEmail();
        const rec = foundUser ? state.accountRecovery?.[foundUser.id] : null;
        const expectedHash = String(rec?.recovery_auth_hash || '').trim().toLowerCase();

        // Constant-time hash comparison
        let match = Boolean(foundUser && expectedHash && providedHash.length === expectedHash.length && providedHash.length >= 32);
        if (match) {
          let diff = 0;
          for (let i = 0; i < expectedHash.length; i += 1) {
            diff |= expectedHash.charCodeAt(i) ^ providedHash.charCodeAt(i);
          }
          match = diff === 0;
        }

        if (!match) {
          logJoinAttempt(state, { userId: `recover:${email}`, ipHash, kind: 'recover', success: false, reason: 'bad_recovery_keys' });
          await saveSystemState(env.VAULT_BUCKET, state);
          return jsonResponse({ ok: false, message: 'Those 12 Keys do not match this account. Check the words and try again.' }, 401, env, request);
        }

        // Update password in Supabase Auth
        const updRes = await fetch(`${env.SUPABASE_URL}/auth/v1/admin/users/${foundUser.id}`, {
          method: 'PUT',
          headers: {
            apikey: env.SUPABASE_SERVICE_ROLE_KEY,
            Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ password, email_confirm: true }),
        });
        if (!updRes.ok) {
          return jsonResponse({ ok: false, message: 'Could not reset password right now. Try again.' }, 500, env, request);
        }

        if (body.wrapped_master_key && body.key_check) {
          state.accountRecovery[foundUser.id] = {
            ...rec,
            email,
            wrapped_master_key: String(body.wrapped_master_key),
            key_check: String(body.key_check),
            updated_at: new Date().toISOString(),
          };
          await saveSystemState(env.VAULT_BUCKET, state);
          await upsertPostgresVaultAccount(foundUser.id, body.wrapped_master_key, body.key_check);
        }

        const freshLogin = await signInDirect(password);
        if (!freshLogin.ok) {
          return jsonResponse({ ok: false, message: 'Password updated. Tap Sign in with your new password.' }, 200, env, request);
        }
        return jsonResponse({
          ok: true,
          session: { access_token: freshLogin.data.access_token, refresh_token: freshLogin.data.refresh_token },
          user: freshLogin.data.user,
          vault_account: {
            wrapped_master_key: body.wrapped_master_key || rec.wrapped_master_key,
            key_check: body.key_check || rec.key_check,
          },
        }, 200, env, request);
      }

      // 4. Sign Up (Create Account + save public.vault_accounts + recovery_auth_hash)
      if (url.pathname === '/api/auth/signup') {
        let createdUserId = null;
        if (env.SUPABASE_SERVICE_ROLE_KEY) {
          const createRes = await fetch(`${env.SUPABASE_URL}/auth/v1/admin/users`, {
            method: 'POST',
            headers: {
              apikey: env.SUPABASE_SERVICE_ROLE_KEY,
              Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ email, password, email_confirm: true }),
          });
          if (createRes.ok) {
            const createdData = await createRes.json().catch(() => ({}));
            createdUserId = createdData?.id || null;
          } else {
            const found = await findUserByEmail();
            if (found && !found.email_confirmed_at) {
              await fetch(`${env.SUPABASE_URL}/auth/v1/admin/users/${found.id}`, {
                method: 'PUT',
                headers: {
                  apikey: env.SUPABASE_SERVICE_ROLE_KEY,
                  Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
                  'Content-Type': 'application/json',
                },
                body: JSON.stringify({ email_confirm: true }),
              });
            }
            const retryLogin = await signInDirect();
            if (retryLogin.ok) {
              const uid = retryLogin.data.user?.id;
              const existingVaultAcc = await fetchPostgresVaultAccount(uid);
              return jsonResponse({
                ok: true,
                alreadyExisted: true,
                session: { access_token: retryLogin.data.access_token, refresh_token: retryLogin.data.refresh_token },
                user: retryLogin.data.user,
                vault_account: existingVaultAcc,
              }, 200, env, request);
            }
            return jsonResponse({ ok: false, message: 'An account with this email already exists. Switch to Sign in and enter your password.' }, 409, env, request);
          }
        }

        const loginAfter = await signInDirect();
        if (!loginAfter.ok) {
          return jsonResponse({ ok: false, message: 'Could not sign into new account. Try tapping Sign in.' }, 400, env, request);
        }
        const uid = createdUserId || loginAfter.data.user?.id;
        if (uid && body.wrapped_master_key && body.key_check) {
          await upsertPostgresVaultAccount(uid, body.wrapped_master_key, body.key_check);
          const state = await loadSystemState(env.VAULT_BUCKET);
          state.accountRecovery = state.accountRecovery || {};
          state.accountRecovery[uid] = {
            email,
            wrapped_master_key: String(body.wrapped_master_key),
            key_check: String(body.key_check),
            recovery_auth_hash: body.recovery_auth_hash ? String(body.recovery_auth_hash) : null,
            updated_at: new Date().toISOString(),
          };
          await saveSystemState(env.VAULT_BUCKET, state);
        }

        return jsonResponse({
          ok: true,
          session: { access_token: loginAfter.data.access_token, refresh_token: loginAfter.data.refresh_token },
          user: loginAfter.data.user,
          vault_account: body.wrapped_master_key ? { wrapped_master_key: body.wrapped_master_key, key_check: body.key_check } : null,
        }, 200, env, request);
      }

      // 5. Sign In (/api/auth/signin)
      let loginRes = await signInDirect();
      if (!loginRes.ok) {
        const rawErr = String(loginRes.data?.error_description || loginRes.data?.msg || '');
        if (/not confirmed/i.test(rawErr)) {
          const found = await findUserByEmail();
          if (found) {
            await fetch(`${env.SUPABASE_URL}/auth/v1/admin/users/${found.id}`, {
              method: 'PUT',
              headers: {
                apikey: env.SUPABASE_SERVICE_ROLE_KEY,
                Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({ email_confirm: true }),
            });
            loginRes = await signInDirect();
          }
        }
      }
      if (!loginRes.ok) {
        return jsonResponse({ ok: false, message: 'Wrong email or password. Try again, or tap Forgot password?' }, 401, env, request);
      }
      const uid = loginRes.data.user?.id;
      const state = await loadSystemState(env.VAULT_BUCKET);
      const vaultAcc = (await fetchPostgresVaultAccount(uid)) || (uid && state.accountRecovery?.[uid] ? {
        wrapped_master_key: state.accountRecovery[uid].wrapped_master_key,
        key_check: state.accountRecovery[uid].key_check,
      } : null);

      return jsonResponse({
        ok: true,
        session: { access_token: loginRes.data.access_token, refresh_token: loginRes.data.refresh_token },
        user: loginRes.data.user,
        vault_account: vaultAcc,
      }, 200, env, request);
    }

    const jwtUser = await verifySupabaseJwt(request, env);

    // Every storage & RPC endpoint requires a verified Supabase user JWT (no shared static token)
    if (!jwtUser) {
      return jsonResponse({ ok: false, error: 'Unauthorized: valid login token required' }, 401, env, request);
    }

    // Per-user sliding-window rate limit
    const rate = checkPerUserRateLimit(jwtUser.id, env);
    if (!rate.allowed) {
      return jsonResponse(
        { ok: false, error: 'Too many requests. Please wait a moment and try again.' },
        429,
        env,
        request,
        { 'Retry-After': String(rate.retryAfterSec) }
      );
    }

    // Authenticated RPC endpoints
    if (url.pathname.startsWith('/api/rpc/')) {
      const action = url.pathname.slice('/api/rpc/'.length);
      const body = request.method === 'POST' ? await request.json().catch(() => ({})) : {};
      let result;
      try {
        result = await handleRpc(action, body, jwtUser, request, env);
      } catch {
        return jsonResponse(
          { ok: false, reason: 'server_error', message: 'Something went wrong on our side. Tap to try again, or send a report.' },
          500,
          env,
          request
        );
      }
      const httpStatus =
        typeof result?.httpStatus === 'number'
          ? result.httpStatus
          : typeof result?.status === 'number' && result.status >= 200 && result.status <= 599
          ? result.status
          : 200;
      return jsonResponse(result, httpStatus, env, request);
    }

    // Helper enforcing strict key syntax + per-user namespace (u/<user_id>/...)
    async function enforceKeyMembership(key, mode) {
      if (!isValidR2Key(key)) return { ok: false, status: 400, error: 'Invalid object key' };
      const needsState = key.startsWith('users/') || key.startsWith('groups/');
      const state = needsState && env.VAULT_BUCKET ? await loadSystemState(env.VAULT_BUCKET) : null;
      if (!canAccessObjectKey({ state, userId: jwtUser.id, key, mode })) {
        return { ok: false, status: 403, error: 'Forbidden: you do not have access to this path' };
      }
      return { ok: true };
    }

    // Single-request upload for locked files <= 20 MB
    if (request.method === 'PUT' && url.pathname === '/object') {
      const key = url.searchParams.get('key');
      const gate = await enforceKeyMembership(key, 'write');
      if (!gate.ok) return jsonResponse({ error: gate.error }, gate.status, env, request);
      const declaredLen = Number(request.headers.get('Content-Length') || 0);
      if (declaredLen > MAX_SINGLE_PUT_BYTES) {
        return jsonResponse({ error: 'Object exceeds 20 MB single-upload limit. Use multipart upload.' }, 413, env, request);
      }
      const bodyBuf = await request.arrayBuffer();
      if (bodyBuf.byteLength > MAX_SINGLE_PUT_BYTES) {
        return jsonResponse({ error: 'Object exceeds 20 MB single-upload limit. Use multipart upload.' }, 413, env, request);
      }
      await env.VAULT_BUCKET.put(key, bodyBuf, {
        httpMetadata: { contentType: 'application/octet-stream' },
      });
      return jsonResponse({ ok: true, key, size: bodyBuf.byteLength }, 200, env, request);
    }

    if (request.method === 'DELETE' && url.pathname === '/object') {
      const key = url.searchParams.get('key');
      const gate = await enforceKeyMembership(key, 'delete');
      if (!gate.ok) return jsonResponse({ error: gate.error }, gate.status, env, request);
      await env.VAULT_BUCKET.delete(key);
      return jsonResponse({ ok: true, deleted: true, key }, 200, env, request);
    }

    if (request.method === 'POST' && url.pathname === '/multipart/create') {
      const { key } = await request.json();
      const gate = await enforceKeyMembership(key, 'write');
      if (!gate.ok) return jsonResponse({ error: gate.error }, gate.status, env, request);
      const upload = await env.VAULT_BUCKET.createMultipartUpload(key);
      return jsonResponse({ key: upload.key, uploadId: upload.uploadId, expiresAt: Date.now() + PRESIGN_TTL_MS }, 200, env, request);
    }

    if (request.method === 'PUT' && url.pathname === '/multipart/part') {
      const key = url.searchParams.get('key');
      const uploadId = url.searchParams.get('uploadId');
      const partNumber = Number(url.searchParams.get('partNumber'));
      const contentLength = Number(request.headers.get('Content-Length') || 0);
      if (contentLength > DEFAULT_MAX_UPLOAD_BYTES) {
        return jsonResponse({ error: 'Part exceeds size limit' }, 413, env, request);
      }
      const gate = await enforceKeyMembership(key, 'write');
      if (!gate.ok) return jsonResponse({ error: gate.error }, gate.status, env, request);
      if (!uploadId || !Number.isInteger(partNumber) || partNumber < 1) {
        return jsonResponse({ error: 'Invalid multipart parameters' }, 400, env, request);
      }
      const upload = env.VAULT_BUCKET.resumeMultipartUpload(key, uploadId);
      const uploadedPart = await upload.uploadPart(partNumber, request.body);
      return jsonResponse({ partNumber: uploadedPart.partNumber, etag: uploadedPart.etag }, 200, env, request);
    }

    if (request.method === 'POST' && url.pathname === '/multipart/complete') {
      const { key, uploadId, parts } = await request.json();
      const gate = await enforceKeyMembership(key, 'write');
      if (!gate.ok) return jsonResponse({ error: gate.error }, gate.status, env, request);
      if (!uploadId || !Array.isArray(parts)) {
        return jsonResponse({ error: 'Invalid complete parameters' }, 400, env, request);
      }
      const upload = env.VAULT_BUCKET.resumeMultipartUpload(key, uploadId);
      await upload.complete(parts);
      return jsonResponse({ ok: true, key }, 200, env, request);
    }

    if (request.method === 'POST' && url.pathname === '/multipart/abort') {
      const { key, uploadId } = await request.json();
      const gate = await enforceKeyMembership(key, 'write');
      if (!gate.ok) return jsonResponse({ error: gate.error }, gate.status, env, request);
      if (!uploadId) return jsonResponse({ error: 'Invalid abort parameters' }, 400, env, request);
      const upload = env.VAULT_BUCKET.resumeMultipartUpload(key, uploadId);
      await upload.abort();
      return jsonResponse({ aborted: true }, 200, env, request);
    }

    if (request.method === 'GET' && url.pathname === '/object') {
      const key = url.searchParams.get('key');
      const gate = await enforceKeyMembership(key, 'read');
      if (!gate.ok) return jsonResponse({ error: gate.error }, gate.status, env, request);
      const obj = await env.VAULT_BUCKET.get(key);
      if (!obj) return new Response('Not found', { status: 404, headers: cors });
      return new Response(obj.body, {
        headers: { 'Content-Type': 'application/octet-stream', ...cors },
      });
    }

    if (request.method === 'POST' && url.pathname === '/host/confirm') {
      const body = await request.json();
      const { handleHostConfirmation } = await import('./confirmHandler.js');
      const mod = await import('libsodium-wrappers-sumo');
      const sodium = mod.default;
      const result = await handleHostConfirmation({
        ...body,
        bucket: env.VAULT_BUCKET,
        sodium,
      });
      return jsonResponse(result, result.status, env, request);
    }

    if (request.method === 'PUT' && url.pathname === '/host/temp-upload') {
      const key = url.searchParams.get('key');
      const gate = await enforceKeyMembership(key, 'write');
      if (!gate.ok) return jsonResponse({ error: gate.error }, gate.status, env, request);
      const expiresAt = String(Date.now() + 24 * 60 * 60 * 1000);
      await env.VAULT_BUCKET.put(key, request.body, { customMetadata: { expiresAt } });
      return jsonResponse({ ok: true, key, expiresAt: Number(expiresAt) }, 200, env, request);
    }

    if (request.method === 'GET' && url.pathname === '/host/temp-object') {
      const key = url.searchParams.get('key');
      const gate = await enforceKeyMembership(key, 'read');
      if (!gate.ok) return jsonResponse({ error: gate.error }, gate.status, env, request);
      const obj = await env.VAULT_BUCKET.get(key);
      if (!obj) return new Response('Not found', { status: 404, headers: cors });
      const expiresAt = Number(obj.customMetadata?.expiresAt || 0);
      if (expiresAt && Date.now() > expiresAt) {
        await env.VAULT_BUCKET.delete(key);
        return new Response('Expired', { status: 410, headers: cors });
      }
      return new Response(obj.body, {
        headers: { 'Content-Type': 'application/octet-stream', ...cors },
      });
    }

    return new Response('Not found', { status: 404, headers: cors });
  },
};
