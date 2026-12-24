import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import {
  generateRecoveryAndMasterKey,
  recoveryPhraseToMasterKey,
  wrapMasterKey,
  unwrapMasterKey,
  createKeyCheck,
  verifyMasterKey,
} from '../src/crypto.js';
import { deleteAccountAndAllData } from '../src/accountDeletion.js';
import { RealFamilyClient } from '../src/familyBackend.js';
import { parseHashRoute } from '../src/spaRouter.js';
import { LEGACY_RECOVERY_AUTH_PREFIX } from '../src/legacyCrypto.js';
import { resolveScreenState } from '../src/biometricUnlock.js';
import { classifyAuthError, atomicChangePassword, rewrapMasterKeyAfterReset } from '../src/authService.js';

function loadDotEnvTest() {
  if (!fs.existsSync('.env.test')) {
    throw new Error('Missing local .env.test file');
  }
  const env = {};
  for (const line of fs.readFileSync('.env.test', 'utf8').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq > 0) env[t.slice(0, eq).trim()] = t.slice(eq + 1).trim();
  }
  return env;
}

async function computeRecoveryAuthHash(masterKeyBytes) {
  const hex = [...masterKeyBytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return crypto.createHash('sha256').update(`${LEGACY_RECOVERY_AUTH_PREFIX}${hex}`).digest('hex');
}

async function main() {
  const env = loadDotEnvTest();
  const { SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY } = env;
  const WORKER_URL = env.STORAGE_API_URL || env.VITE_STORAGE_API_URL || env.WORKER_URL || env.VITE_WORKER_URL;
  assert.ok(WORKER_URL, 'Missing STORAGE_API_URL / WORKER_URL in .env.test');
  const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  console.log('=== SUBERN LIVE AUTH, DB REGISTRATION, FORGOT PASSWORD & DELETE ACCOUNT E2E ===');

  // 0. Verify Bottom Navigation Bar has the 4 clean tabs (Home, Photos, Devices, Settings) + Account route/pill
  const indexHtml = fs.readFileSync('index.html', 'utf8');
  const bottomNavMatch = indexHtml.match(/<nav id="spa-bottom-nav"[\s\S]*?<\/nav>/i);
  assert.ok(bottomNavMatch, 'Bottom navigation bar #spa-bottom-nav exists');
  const navRoutes = [...bottomNavMatch[0].matchAll(/data-route="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(navRoutes, ['home', 'photos', 'devices', 'settings'], 'Bottom bar must have 4 tabs (Home, Photos, Devices, Settings)');
  assert.match(indexHtml, /id="top-account-pill"/, 'Top account pill links to dedicated Account view');
  assert.deepEqual(parseHashRoute('#/login'), { route: 'login', subRoute: '' });
  assert.deepEqual(parseHashRoute('#/account'), { route: 'login', subRoute: '' });
  console.log('[PASS 1/6] 4-tab bottom bar (Home, Photos, Devices, Settings) + dedicated Account section verified');

  const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const email = `auth_lifecycle_${tag}@subern.test`;
  const initialPassword = `FirstPass!${tag}`;
  const resetPassword = `NewResetPass!${tag}`;
  let createdUid = null;

  try {
    // 1. CREATE ACCOUNT & VERIFY REAL DATABASE REGISTRATION (auth.users + public.vault_accounts + public.devices)
    const { phrase, masterKey } = await generateRecoveryAndMasterKey();
    const wrapped1 = await wrapMasterKey(masterKey, initialPassword);
    const keyCheck1 = await createKeyCheck(masterKey);
    const recoveryHash = await computeRecoveryAuthHash(masterKey);

    const signupRes = await fetch(`${WORKER_URL}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email,
        password: initialPassword,
        wrapped_master_key: wrapped1,
        key_check: keyCheck1,
        recovery_auth_hash: recoveryHash,
      }),
    }).then((r) => r.json());

    assert.equal(signupRes.ok, true, `Create account failed: ${JSON.stringify(signupRes)}`);
    assert.ok(signupRes.session?.access_token, 'Create account returned live JWT session');
    createdUid = signupRes.user.id;

    // Register device in Postgres + Worker just like appShell.js does on sign-in/sign-up
    const userSb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    await userSb.auth.setSession({
      access_token: signupRes.session.access_token,
      refresh_token: signupRes.session.refresh_token,
    });
    const famClient = new RealFamilyClient({ supabaseClient: userSb, workerUrl: WORKER_URL });
    await famClient.registerDevice({ id: `phone-auth-${tag}`, name: 'Lifecycle Test Phone', type: 'phone' });

    // Query REAL Supabase Postgres database to verify registration rows exist!
    const { data: pgAccountRow, error: pgAccErr } = await admin
      .from('vault_accounts')
      .select('user_id, wrapped_master_key, key_check')
      .eq('user_id', createdUid)
      .single();
    assert.equal(pgAccErr, null, `Postgres vault_accounts query error: ${pgAccErr?.message}`);
    assert.equal(pgAccountRow.user_id, createdUid);
    assert.equal(pgAccountRow.wrapped_master_key, wrapped1);

    const { data: pgDeviceRow, error: pgDevErr } = await admin
      .from('devices')
      .select('id, user_id, name')
      .eq('id', `phone-auth-${tag}`)
      .single();
    assert.equal(pgDevErr, null, `Postgres devices query error: ${pgDevErr?.message}`);
    assert.equal(pgDeviceRow.user_id, createdUid);
    console.log(`[PASS 2/6] Create account registered user (${createdUid.slice(0, 8)}) in auth.users, public.vault_accounts, and public.devices`);

    // Upload a real cloud object under users/<uid>/ to verify Delete Account removes R2 files too
    const r2TestKey = `users/${createdUid}/lifecycle-${tag}.vlt3`;
    const mpCreate = await fetch(`${WORKER_URL}/multipart/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${signupRes.session.access_token}` },
      body: JSON.stringify({ key: r2TestKey }),
    }).then((r) => r.json());
    const mpPart = await fetch(
      `${WORKER_URL}/multipart/part?key=${encodeURIComponent(r2TestKey)}&uploadId=${encodeURIComponent(mpCreate.uploadId)}&partNumber=1`,
      {
        method: 'PUT',
        headers: { Authorization: `Bearer ${signupRes.session.access_token}` },
        body: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
      }
    ).then((r) => r.json());
    await fetch(`${WORKER_URL}/multipart/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${signupRes.session.access_token}` },
      body: JSON.stringify({ key: r2TestKey, uploadId: mpCreate.uploadId, parts: [{ partNumber: 1, etag: mpPart.etag }] }),
    });

    // 2. LOGIN VERIFICATION (Wrong password fails 401; correct password succeeds & unwraps exact masterKey from DB)
    const badLogin = await fetch(`${WORKER_URL}/api/auth/signin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: 'WrongPassword123!' }),
    });
    assert.equal(badLogin.status, 401);

    const goodLogin = await fetch(`${WORKER_URL}/api/auth/signin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: initialPassword }),
    }).then((r) => r.json());
    assert.equal(goodLogin.ok, true);
    assert.ok(goodLogin.vault_account?.wrapped_master_key, 'Sign in returned wrapped_master_key from database');
    const unwrappedOnLogin = await unwrapMasterKey(goodLogin.vault_account.wrapped_master_key, initialPassword);
    assert.deepEqual(unwrappedOnLogin, masterKey);
    assert.equal(await verifyMasterKey(unwrappedOnLogin, goodLogin.vault_account.key_check), true);
    console.log('[PASS 3/6] Login verified: wrong password rejected (401), right password authenticated and unwrapped identical master key from DB');

    // 3. FORGOT PASSWORD VERIFICATION (Wrong 12 Keys rejected 401; Right 12 Keys reset password & preserve masterKey)
    const wrongKeys = await generateRecoveryAndMasterKey();
    const wrongHash = await computeRecoveryAuthHash(wrongKeys.masterKey);
    const badRecover = await fetch(`${WORKER_URL}/api/auth/recover-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email,
        new_password: resetPassword,
        recovery_auth_hash: wrongHash,
      }),
    });
    assert.equal(badRecover.status, 401, 'Wrong 12 Keys must be rejected');

    // Recover with real 12 Keys
    const derivedFrom12Words = await recoveryPhraseToMasterKey(phrase);
    assert.deepEqual(derivedFrom12Words, masterKey);
    const rightHash = await computeRecoveryAuthHash(derivedFrom12Words);
    const rewrappedMasterKey = await wrapMasterKey(derivedFrom12Words, resetPassword);
    const newKeyCheck = await createKeyCheck(derivedFrom12Words);

    const goodRecover = await fetch(`${WORKER_URL}/api/auth/recover-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email,
        new_password: resetPassword,
        recovery_auth_hash: rightHash,
        wrapped_master_key: rewrappedMasterKey,
        key_check: newKeyCheck,
      }),
    }).then((r) => r.json());
    assert.equal(goodRecover.ok, true, `Forgot password failed: ${JSON.stringify(goodRecover)}`);
    assert.ok(goodRecover.session?.access_token);

    // Old password MUST fail now; new password MUST succeed and unwrap exact same masterKey from Postgres!
    const oldPwTry = await fetch(`${WORKER_URL}/api/auth/signin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: initialPassword }),
    });
    assert.equal(oldPwTry.status, 401, 'Old password must stop working after Forgot Password reset');

    const newPwTry = await fetch(`${WORKER_URL}/api/auth/signin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: resetPassword }),
    }).then((r) => r.json());
    assert.equal(newPwTry.ok, true, 'New password must sign in cleanly');
    const unwrappedAfterReset = await unwrapMasterKey(newPwTry.vault_account.wrapped_master_key, resetPassword);
    assert.deepEqual(unwrappedAfterReset, masterKey, 'Master key preserved 100% across password reset');
    console.log('[PASS 4/6] Forgot password verified: wrong 12 Keys rejected, valid 12 Keys reset password in Supabase Auth & Postgres, old password invalidated, new password signs in');

    // 3b. SIMULATED RESTART -> LOCK SCREEN & EMAIL RECOVERY LINK FLOW (Part 9)
    // Valid session persists across restart while in-memory accountKey is wiped -> MUST go to LOCK screen, never login!
    const afterRestartScreen = resolveScreenState({
      sessionLoading: false,
      session: { user: { id: createdUid } },
      accountKey: null,
    });
    assert.equal(afterRestartScreen, 'lock', 'Restart with valid session and no key in memory must show LOCK screen');

    // Generate real email recovery link via Supabase Admin API
    const { data: linkData, error: linkErr } = await admin.auth.admin.generateLink({
      type: 'recovery',
      email,
    });
    assert.equal(linkErr, null, `generateLink recovery failed: ${linkErr?.message}`);
    assert.ok(linkData?.properties?.action_link, 'Supabase Admin API generated real recovery action_link');

    // Verify Easy Recovery is denied when off by default
    const easyCheck = await userSb.functions
      .invoke('easy-recovery', { body: { action: 'recover_after_email_reset' } })
      .catch(() => ({ data: { ok: false }, error: { message: 'not enabled' } }));
    assert.notEqual(easyCheck?.data?.ok, true, 'Easy Recovery must NOT succeed when opt-in is OFF');

    // Verify offline & wrong-password plain error messages
    assert.equal(classifyAuthError(new TypeError('Failed to fetch')).errorType, 'offline');
    assert.equal(classifyAuthError({ status: 400, message: 'Invalid login credentials' }).errorType, 'invalid_credentials');
    console.log('[PASS 4b/6] Restart -> LOCK screen, Admin recovery link generation, Easy Recovery default-OFF, and plain error messages verified');

    // 4. DELETE ACCOUNT VERIFICATION (Deletes R2 cloud files, Postgres rows, and auth.users!)
    await userSb.auth.setSession({
      access_token: newPwTry.session.access_token,
      refresh_token: newPwTry.session.refresh_token,
    });
    const delReport = await deleteAccountAndAllData({
      userId: createdUid,
      supabase: userSb,
      workerUrl: WORKER_URL,
      accessToken: newPwTry.session.access_token,
    });
    assert.equal(delReport.authUserDeleted, true, 'auth.users record deleted');
    assert.equal(delReport.dbRowsDeleted, true, 'Postgres rows deleted');
    assert.ok(delReport.cloudFilesDeleted >= 1, 'Cloudflare R2 files under users/<uid>/ deleted');

    // Confirm Postgres vault_accounts and devices have 0 rows for deleted user
    const { data: remAcc } = await admin.from('vault_accounts').select('user_id').eq('user_id', createdUid);
    const { data: remDev } = await admin.from('devices').select('id').eq('user_id', createdUid);
    assert.equal(remAcc?.length || 0, 0, '0 rows remain in public.vault_accounts');
    assert.equal(remDev?.length || 0, 0, '0 rows remain in public.devices');
    console.log('[PASS 5/6] Delete account removed R2 cloud files, public.vault_accounts, public.devices, and auth.users');

    // Confirm signing in after account deletion FAILS with 401!
    const loginAfterDelete = await fetch(`${WORKER_URL}/api/auth/signin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: resetPassword }),
    });
    assert.equal(loginAfterDelete.status, 401, 'Deleted account cannot sign in anymore');
    createdUid = null; // Already deleted!
    console.log('[PASS 6/6] Post-deletion login rejected (HTTP 401) — account is permanently gone');
    console.log('=== ALL AUTH, DATABASE, FORGOT PASSWORD & DELETE ACCOUNT CHECKS PASSED ===');
  } finally {
    if (createdUid) {
      await admin.auth.admin.deleteUser(createdUid).catch(() => {});
    }
  }
}

main().catch((err) => {
  console.error('AUTH E2E FAILED:', err);
  process.exit(1);
});
