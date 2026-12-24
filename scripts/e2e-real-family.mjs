import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import {
  RealFamilyClient,
  generateGroupKey,
  wrapGroupKeyForMember,
  unwrapGroupKeyForMember,
  getOrCreateMemberBoxKeypair,
} from '../src/familyBackend.js';
import { unlockAccountKey, encryptImageFile, decryptImageBlob } from '../src/crypto.js';

function loadDotEnvTest() {
  if (!fs.existsSync('.env.test')) {
    throw new Error('Missing local .env.test file (required for live 3-account E2E verification).');
  }
  const env = {};
  for (const line of fs.readFileSync('.env.test', 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq > 0) env[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
  }
  return env;
}

function makeMemStore() {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) };
}

async function main() {
  const env = loadDotEnvTest();
  const { SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY } = env;
  const WORKER_URL = env.STORAGE_API_URL || env.VITE_STORAGE_API_URL || env.WORKER_URL || env.VITE_WORKER_URL;
  assert.ok(SUPABASE_URL && SUPABASE_ANON_KEY && SUPABASE_SERVICE_ROLE_KEY && WORKER_URL, 'All .env.test vars must be set');

  const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const runTag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const createdUserIds = [];

  async function createAndSignInTestUser(roleLabel) {
    const email = `e2e_${roleLabel}_${runTag}@subern.test`;
    const password = `TestPass!${runTag}_${roleLabel}`;
    const { data: created, error: createErr } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });
    if (createErr) throw new Error(`Failed creating ${roleLabel}: ${createErr.message}`);
    createdUserIds.push(created.user.id);

    const userSb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: signed, error: signErr } = await userSb.auth.signInWithPassword({ email, password });
    if (signErr) throw new Error(`Failed signing in ${roleLabel}: ${signErr.message}`);

    const client = new RealFamilyClient({ supabaseClient: userSb, workerUrl: WORKER_URL });
    const boxKp = await getOrCreateMemberBoxKeypair(makeMemStore());
    return { id: created.user.id, email, password, sb: userSb, client, jwt: signed.session.access_token, boxKp };
  }

  console.log('=== SUBERN LIVE 3-ACCOUNT END-TO-END VERIFICATION ===');
  console.log(`Target Supabase: ${SUPABASE_URL}`);
  console.log(`Target R2 Worker: ${WORKER_URL}`);

  try {
    const owner = await createAndSignInTestUser('owner');
    const member = await createAndSignInTestUser('member');
    const stranger = await createAndSignInTestUser('stranger');
    console.log(`[PASS] Created & signed in 3 real Supabase accounts: owner (${owner.id.slice(0, 8)}), member (${member.id.slice(0, 8)}), stranger (${stranger.id.slice(0, 8)})`);

    // Register devices
    await owner.client.registerDevice({ id: `phone-owner-${runTag}`, name: 'Param Phone', type: 'phone' });
    await member.client.registerDevice({ id: `phone-mom-${runTag}`, name: 'Mom Phone', type: 'phone' });
    await stranger.client.registerDevice({ id: `phone-stranger-${runTag}`, name: 'Stranger Phone', type: 'phone' });
    const conn = await owner.client.connectionCheck();
    assert.equal(conn.signedIn && conn.serverReachable && conn.cloudStorageReachable && conn.deviceRegistered, true);
    console.log('[PASS] Connection check & live device registration passed');

    // ---------------- PART A: FAMILY GROUP (FAM-) ----------------
    const groupKey = await generateGroupKey();
    const wrappedOwnerKey = await wrapGroupKeyForMember(groupKey, owner.boxKp.publicKeyB64);
    const grpCreate = await owner.client.createFamilyGroup({
      name: 'Turakhia Family',
      ownerName: 'Param',
      requireApproval: true,
      publicKey: owner.boxKp.publicKeyB64,
      wrappedGroupKey: wrappedOwnerKey,
    });
    assert.equal(grpCreate.ok, true);
    const groupId = grpCreate.group_id;

    // 1. Revoked code test ("Make a new code" revokes old one)
    const firstCodeRes = await owner.client.createGroupCode({ groupId, ttlSeconds: 3600, maxUses: 2 });
    assert.match(firstCodeRes.code, /^FAM-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}$/);
    const activeCodeRes = await owner.client.createGroupCode({ groupId, ttlSeconds: 3600, maxUses: 1 });
    const revokedTry = await member.client.redeemGroupCode({ code: firstCodeRes.code, displayName: 'Mom', _testIp: `10.1.0.${runTag}` });
    assert.equal(revokedTry.ok, false);
    assert.equal(revokedTry.message, 'This code was turned off. Ask for a new one.');
    console.log(`[PASS] Unambiguous FAM- code (${activeCodeRes.code}) generated & old code revocation verified`);

    // 2. Wrong-type code check (entering LAP- in group box)
    const wrongTypeGrp = await member.client.redeemGroupCode({ code: 'LAP-4F7K-92QM', displayName: 'Mom', _testIp: `10.2.0.${runTag}` });
    assert.equal(wrongTypeGrp.message, 'That is a laptop code. Use Join a family laptop instead.');
    console.log('[PASS] Wrong-type code (LAP- in group box) shows exact plain-English guidance');

    // 3. Normalisation ("fam xxxx yyyy" lowercase with spaces) -> pending -> owner approves -> member active
    const messyCode = activeCodeRes.code.toLowerCase().replace(/-/g, '  ');
    const redeemRes = await member.client.redeemGroupCode({
      code: messyCode,
      displayName: 'Mom',
      publicKey: member.boxKp.publicKeyB64,
      _testIp: `10.3.0.${runTag}`,
    });
    assert.equal(redeemRes.ok, true, `redeemRes failed: ${JSON.stringify(redeemRes)}`);
    assert.equal(redeemRes.status, 'pending');
    assert.equal(redeemRes.message, 'Waiting for Param to allow you.');

    // Max uses check (maxUses was 1, so stranger gets "This code is full")
    const fullTry = await stranger.client.redeemGroupCode({ code: activeCodeRes.code, displayName: 'Stranger', _testIp: `10.4.0.${runTag}` });
    assert.equal(fullTry.ok, false);
    assert.equal(fullTry.message, 'This code is full. Ask for a new one.');
    console.log('[PASS] Code normalisation, pending approval state, and max-uses enforcement verified');

    // Owner approves Mom and wraps groupKey to Mom's public key
    const wrappedForMom = await wrapGroupKeyForMember(groupKey, member.boxKp.publicKeyB64);
    const approveRes = await owner.client.approveGroupMember({
      groupId,
      memberUserId: member.id,
      wrappedGroupKey: wrappedForMom,
    });
    assert.equal(approveRes.ok, true);

    const momState = await member.client.getMyFamilyState();
    const momGroup = momState.groups.find((g) => g.id === groupId);
    assert.equal(momGroup?.my_status, 'active');
    const unwrappedByMom = await unwrapGroupKeyForMember(
      momGroup.my_wrapped_group_key,
      member.boxKp.publicKeyB64,
      member.boxKp.privateKeyB64
    );
    assert.deepEqual(unwrappedByMom, groupKey);
    console.log('[PASS] Owner approved member; member sees active and unwrapped sealed-box group key');

    // 4. Family Album upload to REAL R2 & stranger isolation
    const albumObjectKey = `groups/${groupId}/alb-${runTag}.vlt3`;
    const fakePhoto = new File([new Uint8Array([10, 20, 30, 40, 50])], 'family_pic.jpg', { type: 'image/jpeg' });
    const { encryptedBlob: encAlbumBlob } = await encryptImageFile(fakePhoto, null, { accountKey: groupKey });

    // Upload via real Worker multipart with Mom's real Supabase JWT
    const createMp = await fetch(`${WORKER_URL}/multipart/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${member.jwt}` },
      body: JSON.stringify({ key: albumObjectKey }),
    }).then((r) => r.json());
    assert.ok(createMp.uploadId, 'Active group member can upload to groups/<groupId>/ in R2');
    const partMp = await fetch(
      `${WORKER_URL}/multipart/part?key=${encodeURIComponent(albumObjectKey)}&uploadId=${encodeURIComponent(createMp.uploadId)}&partNumber=1`,
      { method: 'PUT', headers: { Authorization: `Bearer ${member.jwt}` }, body: await encAlbumBlob.arrayBuffer() }
    ).then((r) => r.json());
    await fetch(`${WORKER_URL}/multipart/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${member.jwt}` },
      body: JSON.stringify({ key: albumObjectKey, uploadId: createMp.uploadId, parts: [{ partNumber: 1, etag: partMp.etag }] }),
    });

    await member.client.addFamilyAlbumItem({
      groupId,
      id: `alb-${runTag}`,
      r2PreviewKey: albumObjectKey,
      sha256: 'sha-album-test',
      sizeBytes: encAlbumBlob.size,
    });

    // Owner reads & decrypts Mom's shared Family Album item from real R2
    const ownerAlbum = await owner.client.listFamilyAlbumItems({ groupId });
    assert.equal(ownerAlbum.ok, true);
    assert.equal(ownerAlbum.items.length, 1);
    const ownerFetchR2 = await fetch(`${WORKER_URL}/object?key=${encodeURIComponent(albumObjectKey)}`, {
      headers: { Authorization: `Bearer ${owner.jwt}` },
    });
    assert.equal(ownerFetchR2.status, 200);

    // Stranger sees ZERO groups, gets 403 on album list, and gets 403 from R2 Worker!
    const strangerState = await stranger.client.getMyFamilyState();
    assert.equal(strangerState.groups.length, 0);
    const strangerAlbum = await stranger.client.listFamilyAlbumItems({ groupId });
    assert.equal(strangerAlbum.ok, false);
    const strangerFetchR2 = await fetch(`${WORKER_URL}/object?key=${encodeURIComponent(albumObjectKey)}`, {
      headers: { Authorization: `Bearer ${stranger.jwt}` },
    });
    assert.equal(strangerFetchR2.status, 403);
    console.log('[PASS] Real R2 Family Album sharing works for members and blocks strangers (HTTP 403)');

    // 5. Expiry check
    const expCodeRes = await owner.client.createGroupCode({ groupId, ttlSeconds: 60, maxUses: 5 });
    const expiredTry = await stranger.client.redeemGroupCode({
      code: expCodeRes.code,
      displayName: 'Stranger',
      _testNowMs: Date.now() + 120 * 1000,
      _testIp: `10.5.0.${runTag}`,
    });
    assert.equal(expiredTry.message, 'This code has expired. Ask for a new one.');
    console.log('[PASS] Expired code rejected with plain-English message');

    // ---------------- PART B: FAMILY LAPTOP (LAP-) ----------------
    // 1. Phone device CANNOT create a laptop code
    const phoneFakeLap = await owner.client.registerFamilyLaptop({
      deviceId: `phone-owner-${runTag}`,
      name: 'Fake Laptop',
      ownerName: 'Param',
    });
    assert.equal(phoneFakeLap.ok, false);
    console.log('[PASS] Phone device blocked from creating a Family Laptop code');

    // 2. Real laptop device registers & generates LAP- code
    const laptopDeviceId = `laptop-owner-${runTag}`;
    await owner.client.registerDevice({ id: laptopDeviceId, name: 'Param Windows Laptop', type: 'laptop' });
    const lapReg = await owner.client.registerFamilyLaptop({
      deviceId: laptopDeviceId,
      name: "Param's Family Laptop",
      ownerName: 'Param',
      defaultQuotaBytes: 1024, // 1 KB quota to test quota limit cleanly
    });
    assert.equal(lapReg.ok, true);
    const laptopId = lapReg.laptop_id;

    const lapCodeRes = await owner.client.createLaptopCode({ laptopId, deviceId: laptopDeviceId, ttlSeconds: 86400, maxUses: 5 });
    assert.equal(lapCodeRes.ok, true);
    assert.match(lapCodeRes.code, /^LAP-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}$/);

    // Wrong-type check (FAM- entered in laptop box)
    const wrongTypeLap = await member.client.redeemLaptopCode({ code: 'FAM-4F7K-92QM', displayName: 'Mom Phone', _testIp: `10.6.0.${runTag}` });
    assert.equal(wrongTypeLap.message, 'That is a group code. Use Join a family group instead.');

    // Mom's phone redeems LAP- code -> Owner's laptop allows
    const lapRedeem = await member.client.redeemLaptopCode({ code: lapCodeRes.code, displayName: 'Mom Phone', _testIp: `10.7.0.${runTag}` });
    assert.equal(lapRedeem.ok, true);
    assert.equal(lapRedeem.status, 'pending');
    await owner.client.approveLaptopMember({ laptopId, memberUserId: member.id });
    console.log(`[PASS] Family Laptop code (${lapCodeRes.code}) redeemed by phone and allowed by laptop`);

    // 3. Member uploads private VLT3 encrypted photo to users/<member.id>/... on REAL R2
    const { accountKey: momPrivateKey } = await unlockAccountKey(member.password);
    const { accountKey: ownerPrivateKey } = await unlockAccountKey(owner.password);
    const momSecretBytes = new Uint8Array([99, 88, 77, 66, 55, 44]);
    const { encryptedBlob: momPrivateVlt3 } = await encryptImageFile(
      new File([momSecretBytes], 'mom_private.jpg', { type: 'image/jpeg' }),
      null,
      { accountKey: momPrivateKey }
    );
    const momPrivateR2Key = `users/${member.id}/priv-${runTag}.vlt3`;
    const mp2 = await fetch(`${WORKER_URL}/multipart/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${member.jwt}` },
      body: JSON.stringify({ key: momPrivateR2Key }),
    }).then((r) => r.json());
    const p2 = await fetch(
      `${WORKER_URL}/multipart/part?key=${encodeURIComponent(momPrivateR2Key)}&uploadId=${encodeURIComponent(mp2.uploadId)}&partNumber=1`,
      { method: 'PUT', headers: { Authorization: `Bearer ${member.jwt}` }, body: await momPrivateVlt3.arrayBuffer() }
    ).then((r) => r.json());
    await fetch(`${WORKER_URL}/multipart/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${member.jwt}` },
      body: JSON.stringify({ key: momPrivateR2Key, uploadId: mp2.uploadId, parts: [{ partNumber: 1, etag: p2.etag }] }),
    });

    const itemOk = await member.client.upsertVaultItem({
      id: `priv-${runTag}`,
      sha256: 'sha-mom-priv',
      size_bytes: 500,
      destination: 'family',
      family_laptop_id: laptopId,
      r2_key: momPrivateR2Key,
    });
    assert.equal(itemOk.ok, true);

    // Quota exceeded on second 800-byte item (500 + 800 > 1024)
    const itemOver = await member.client.upsertVaultItem({
      id: `priv-over-${runTag}`,
      sha256: 'sha-mom-over',
      size_bytes: 800,
      destination: 'family',
      family_laptop_id: laptopId,
      r2_key: momPrivateR2Key,
    });
    assert.equal(itemOver.quotaExceeded, true);
    assert.equal(itemOver.message, 'The family laptop is full. Ask Param to make more room.');

    // Stranger/other user CANNOT read Mom's private R2 file (HTTP 403)
    const strangerPrivRes = await fetch(`${WORKER_URL}/object?key=${encodeURIComponent(momPrivateR2Key)}`, {
      headers: { Authorization: `Bearer ${stranger.jwt}` },
    });
    assert.equal(strangerPrivRes.status, 403);

    // Owner's laptop CAN fetch the locked ciphertext blob for backup, CANNOT decrypt it!
    const ownerCipherRes = await fetch(`${WORKER_URL}/object?key=${encodeURIComponent(momPrivateR2Key)}`, {
      headers: { Authorization: `Bearer ${owner.jwt}` },
    });
    assert.equal(ownerCipherRes.status, 200);
    const cipherBlob = new Blob([await ownerCipherRes.arrayBuffer()]);
    await assert.rejects(() => decryptImageBlob(cipherBlob, ownerPrivateKey), /Wrong key or corrupted/);
    console.log('[PASS] Quota limit, cross-member HTTP 403 isolation, and zero-knowledge owner cannot-decrypt verified');

    // ---------------- PART C: KEY ROTATION ON REMOVAL, LEAVING & 5-TRY LOCKOUT ----------------
    const remRes = await owner.client.removeGroupMember({ groupId, memberUserId: member.id });
    assert.equal(remRes.ok, true);
    assert.equal(remRes.new_key_version, 2);

    // Removed member can no longer read group album items or R2 group path
    const removedR2 = await fetch(`${WORKER_URL}/object?key=${encodeURIComponent(albumObjectKey)}`, {
      headers: { Authorization: `Bearer ${member.jwt}` },
    });
    assert.equal(removedR2.status, 403);
    console.log('[PASS] Member removal rotates group key_version and immediately revokes R2 access (HTTP 403)');

    // 5 wrong tries rate-limit lockout check on stranger
    const lockIp = `10.99.0.${runTag}`;
    for (let i = 0; i < 4; i += 1) {
      await stranger.client.redeemGroupCode({ code: `FAM-2222-333${i + 2}`, displayName: 'Stranger', _testIp: lockIp });
    }
    const lockedOut = await stranger.client.redeemGroupCode({ code: 'FAM-9999-8888', displayName: 'Stranger', _testIp: lockIp });
    assert.equal(lockedOut.reason, 'rate_limited');
    assert.match(lockedOut.message, /^Too many tries\. Please wait \d+ minutes\.$/);
    console.log(`[PASS] 5-attempt lockout verified ("${lockedOut.message}")`);

    console.log('=== ALL LIVE 3-ACCOUNT END-TO-END CHECKS PASSED ===');
  } finally {
    for (const uid of createdUserIds) {
      await admin.auth.admin.deleteUser(uid).catch(() => {});
    }
    console.log(`[CLEANUP] Deleted ${createdUserIds.length} temporary test accounts.`);
  }
}

main().catch((err) => {
  console.error('E2E FAILED:', err);
  process.exit(1);
});
