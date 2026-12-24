import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  AUTH_STORAGE_KEY,
  scrubAuthLogText,
  logAuthEvent,
  getAuthEventLog,
  clearAuthEventLog,
  isInvalidRefreshTokenError,
  createSessionManager,
} from '../src/supabaseClient.js';
import {
  RECOVERY_DEFAULT,
  LEGACY_ACCOUNT_MIRROR_KEY,
  EASY_RECOVERY_CONSENT_TEXT,
  classifyAuthError,
  migrateLegacyLocalAccountMirror,
  atomicSignup,
  signInWithRetry,
  requestPasswordResetEmail,
  resetEmailCooldownForTests,
  validateNewPasswordStrength,
  atomicChangePassword,
  repairMissingVaultAccount,
  rewrapMasterKeyAfterReset,
  toggleEasyRecovery,
} from '../src/authService.js';
import {
  DEFAULT_AUTO_LOCK_MINUTES,
  shouldAutoLockAfterBackground,
  resolveScreenState,
} from '../src/biometricUnlock.js';
import {
  isCompleteJoinCode,
  mapJoinFailureReason,
  buildWelcomeMessage,
  showWelcomeMoment,
  hasShownWelcome,
} from '../src/welcomeMoment.js';
import {
  generateRecoveryAndMasterKey,
  wrapMasterKey,
  unwrapMasterKey,
  createKeyCheck,
} from '../src/crypto.js';

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

function createMockSupabase({
  vaultRow = null,
  upsertError = null,
  readbackTamper = false,
  updateUserError = null,
  signInFn = null,
  signUpFn = null,
  refreshFn = null,
  getSessionFn = null,
  resetEmailCalls = [],
} = {}) {
  let row = vaultRow ? { ...vaultRow } : null;
  let autoRefreshRunning = true;
  let signOutCount = 0;
  let authListeners = [];

  const from = (table) => {
    assert.equal(table, 'vault_accounts');
    return {
      select() {
        return {
          eq() {
            return {
              maybeSingle: async () => ({ data: row ? { ...row } : null, error: null }),
              single: async () => {
                if (!row) return { data: null, error: { message: 'Not found' } };
                const out = readbackTamper ? { ...row, wrapped_master_key: 'tampered' } : { ...row };
                return { data: out, error: null };
              },
            };
          },
        };
      },
      upsert: async (payload) => {
        if (upsertError) return { error: upsertError };
        row = { ...(row || {}), ...payload };
        return { error: null };
      },
      update(payload) {
        let eqVersion = null;
        const chain = {
          eq(col, val) {
            if (col === 'key_version') eqVersion = val;
            return chain;
          },
          select: async () => {
            if (!row || (eqVersion !== null && row.key_version !== eqVersion)) {
              return { data: [], error: null };
            }
            row = { ...row, ...payload };
            return { data: [{ key_version: row.key_version }], error: null };
          },
          then(resolve) {
            if (row && (eqVersion === null || row.key_version === eqVersion)) {
              row = { ...row, ...payload };
            }
            resolve({ error: null });
          },
        };
        return chain;
      },
    };
  };

  return {
    getRow: () => row,
    isAutoRefreshRunning: () => autoRefreshRunning,
    getSignOutCount: () => signOutCount,
    from,
    auth: {
      onAuthStateChange(cb) {
        authListeners.push(cb);
        return { data: { subscription: { unsubscribe: () => {} } } };
      },
      getSession: getSessionFn || (async () => ({ data: { session: null }, error: null })),
      refreshSession: refreshFn || (async () => ({ data: { session: null }, error: null })),
      startAutoRefresh: () => { autoRefreshRunning = true; },
      stopAutoRefresh: () => { autoRefreshRunning = false; },
      signOut: async () => { signOutCount += 1; return { error: null }; },
      signUp: signUpFn || (async ({ email }) => ({
        data: { user: { id: 'u-1', email }, session: { access_token: 'tok', user: { id: 'u-1', email } } },
        error: null,
      })),
      signInWithPassword: signInFn || (async () => ({ data: { user: null, session: null }, error: { status: 400, message: 'Invalid login credentials' } })),
      updateUser: async () => ({ error: updateUserError }),
      resetPasswordForEmail: async (email, opts) => {
        resetEmailCalls.push({ email, opts });
        return { error: null };
      },
    },
  };
}

test('Part 1: One-time legacy localStorage mirror migrates, verifies read-back, then deletes local copy', async () => {
  const storage = createMemoryStorage({
    [LEGACY_ACCOUNT_MIRROR_KEY]: JSON.stringify({
      'alice@example.com': { wrappedMasterKey: 'VLTW_abc', keyCheck: 'CHK_123' },
    }),
  });
  const sb = createMockSupabase();
  const res = await migrateLegacyLocalAccountMirror({
    supabaseClient: sb,
    userId: 'u-alice',
    email: 'alice@example.com',
    storage,
  });
  assert.equal(res.migrated, true);
  assert.equal(res.deletedLocal, true);
  assert.equal(storage.getItem(LEGACY_ACCOUNT_MIRROR_KEY), null);
  assert.equal(sb.getRow().wrapped_master_key, 'VLTW_abc');

  // Must NOT delete local copy if read-back verification fails!
  const storage2 = createMemoryStorage({
    [LEGACY_ACCOUNT_MIRROR_KEY]: JSON.stringify({
      'bob@example.com': { wrappedMasterKey: 'VLTW_bob', keyCheck: 'CHK_bob' },
    }),
  });
  const sbTamper = createMockSupabase({ readbackTamper: true });
  const res2 = await migrateLegacyLocalAccountMirror({
    supabaseClient: sbTamper,
    userId: 'u-bob',
    email: 'bob@example.com',
    storage: storage2,
  });
  assert.equal(res2.migrated, false);
  assert.equal(res2.deletedLocal, false);
  assert.ok(storage2.getItem(LEGACY_ACCOUNT_MIRROR_KEY), 'Local copy must remain if read-back fails');
});

test('Part 1: Atomic signup verifies read-back before returning Keys, and rolls back on failure', async () => {
  const sbOk = createMockSupabase();
  const okRes = await atomicSignup({
    email: 'newuser@example.com',
    password: 'StrongPassword9!',
    supabaseClient: sbOk,
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.phrase.split(' ').length, 12);
  assert.equal(sbOk.getRow().wrapped_master_key, okRes.wrappedMasterKey);

  // If saving vault_accounts fails, rollback runs and NO Keys are returned
  let rollbackCalled = false;
  const sbFail = createMockSupabase({ upsertError: { message: 'DB unavailable' } });
  const failRes = await atomicSignup({
    email: 'halfmade@example.com',
    password: 'StrongPassword9!',
    supabaseClient: sbFail,
    onRollbackHalfMadeAccount: async () => { rollbackCalled = true; },
  });
  assert.equal(failRes.ok, false);
  assert.equal(failRes.phrase, undefined);
  assert.equal(rollbackCalled, true);
  assert.equal(sbFail.getSignOutCount(), 1);
});

test('Part 2: Single session manager waits for getSession, handles Capacitor pause/resume, never signs out on network error, and scrubs auth log', async () => {
  assert.equal(AUTH_STORAGE_KEY, 'subern_auth_session_v1');

  const fakeSession = { access_token: 'eyJhbGciOiJIUzI1NiJ9.payload.sig', user: { id: 'u-1', email: 'secret@example.com' } };
  const sb = createMockSupabase({
    getSessionFn: async () => ({ data: { session: fakeSession }, error: null }),
    refreshFn: async () => ({ data: { session: null }, error: new TypeError('Failed to fetch') }),
  });

  const mgr = createSessionManager(sb);
  const initial = await mgr.waitForInitialSession();
  assert.equal(initial.user.id, 'u-1');

  // Pause stops autoRefresh, Resume starts autoRefresh & marks refresh needed
  mgr.handleAppVisibilityChange(false);
  assert.equal(sb.isAutoRefreshRunning(), false);
  mgr.handleAppVisibilityChange(true);
  assert.equal(sb.isAutoRefreshRunning(), true);
  assert.equal(mgr.getNeedsResumeRefresh(), true);

  // Refresh fails with network error -> MUST NOT sign out!
  const afterNetErr = await mgr.ensureFreshSession();
  assert.equal(afterNetErr.user.id, 'u-1');
  assert.equal(sb.getSignOutCount(), 0);
  assert.equal(isInvalidRefreshTokenError(new TypeError('Failed to fetch')), false);
  assert.equal(isInvalidRefreshTokenError({ status: 400, message: 'Invalid Refresh Token: refresh_token_not_found' }), true);

  // Explicit sign out DOES sign out
  await mgr.explicitSignOut();
  assert.equal(sb.getSignOutCount(), 1);
  assert.equal(mgr.getSession(), null);

  // Auth event log scrubs tokens and emails completely
  clearAuthEventLog();
  logAuthEvent('TEST_EVENT', 'user alice@example.com Bearer eyJhbGciOiJIUzI1NiJ9.abcdef123456.sig1234');
  const log = getAuthEventLog();
  const last = log[log.length - 1];
  assert.equal(last.detail.includes('alice@example.com'), false);
  assert.equal(last.detail.includes('eyJhbGci'), false);
  assert.equal(scrubAuthLogText('token=supersecret123'), '[redacted]');
  mgr.destroy();
});

test('Part 3: Locked is NOT signed out, Keystore wraps master key only, background auto-lock defaults to 5 min, and repair flow works', async () => {
  assert.equal(DEFAULT_AUTO_LOCK_MINUTES, 5);
  assert.equal(shouldAutoLockAfterBackground(4 * 60 * 1000, 5), false);
  assert.equal(shouldAutoLockAfterBackground(5 * 60 * 1000, 5), true);
  assert.equal(shouldAutoLockAfterBackground(60 * 60 * 1000, 0), false);

  assert.equal(resolveScreenState({ sessionLoading: true, session: null }), 'loading');
  assert.equal(resolveScreenState({ sessionLoading: false, session: null }), 'login');
  assert.equal(resolveScreenState({ sessionLoading: false, session: { user: { id: '1' } }, accountKey: null }), 'lock');
  assert.equal(resolveScreenState({ sessionLoading: false, session: { user: { id: '1' } }, accountKey: null, missingVaultAccount: true }), 'repair_keys');
  assert.equal(resolveScreenState({ sessionLoading: false, session: { user: { id: '1' } }, accountKey: new Uint8Array(32) }), 'unlocked');

  // Verify Android BiometricPlugin requires user auth & wraps masterKeyB64 (never password)
  const bioJava = fs.readFileSync('android/app/src/main/java/com/vaultline/app/BiometricPlugin.java', 'utf8');
  assert.ok(bioJava.includes('setUserAuthenticationRequired(true)'));
  assert.ok(bioJava.includes('BIOMETRIC_STRONG'));
  assert.ok(bioJava.includes('DEVICE_CREDENTIAL'));
  assert.ok(bioJava.includes('saveWrappedMasterKey'));

  // Missing vault_accounts repair flow
  const { phrase, masterKey } = await generateRecoveryAndMasterKey();
  const sb = createMockSupabase();
  const repaired = await repairMissingVaultAccount({
    supabaseClient: sb,
    userId: 'u-repair',
    phrase,
    password: 'RepairedPassword9!',
  });
  assert.equal(repaired.ok, true);
  assert.deepEqual(repaired.masterKey, masterKey);
  assert.equal(sb.getRow().user_id, 'u-repair');
});

test('Part 4: Clear sign-in errors, single retry on network failure, and no in-memory login lockout', async () => {
  assert.equal(classifyAuthError({ status: 400, message: 'Invalid login credentials' }).message, 'Wrong email or password. Check both and try again.');
  assert.equal(classifyAuthError(new TypeError('Failed to fetch')).errorType, 'offline');
  assert.equal(classifyAuthError({ message: 'Email not confirmed' }).canResend, true);
  assert.equal(classifyAuthError({ status: 429, message: 'Too many requests, wait 45 seconds' }).retryAfterSec, 45);
  assert.equal(classifyAuthError({ status: 500, message: 'Internal server error' }).canReport, true);

  // Single retry on transient network failure succeeds on attempt 2
  let attempts = 0;
  const sbRetry = createMockSupabase({
    vaultRow: { user_id: 'u-1', wrapped_master_key: 'VLTW_x', key_check: 'CHK_x' },
    signInFn: async () => {
      attempts += 1;
      if (attempts === 1) throw new TypeError('Failed to fetch');
      return { data: { user: { id: 'u-1', email: 'a@b.com' }, session: { access_token: 'ok' } }, error: null };
    },
  });
  const res = await signInWithRetry({ email: 'a@b.com', password: 'Password1!', supabaseClient: sbRetry });
  assert.equal(res.ok, true);
  assert.equal(attempts, 2);

  // Confirm src/account.js has NO localStorage mirror and NO in-memory RateLimiter
  const accSrc = fs.readFileSync('src/account.js', 'utf8');
  assert.equal(accSrc.includes('vaultline_accounts_v1'), false);
  assert.equal(accSrc.includes('RateLimiter'), false);
});

test('Part 5: Email reset cooldown, password strength, atomic password change rollback, Private default & opt-in Easy Recovery', async () => {
  assert.equal(RECOVERY_DEFAULT, 'private');
  assert.ok(EASY_RECOVERY_CONSENT_TEXT.includes('our service could technically unlock them'));

  resetEmailCooldownForTests();
  const calls = [];
  const sbReset = createMockSupabase({ resetEmailCalls: calls });
  const r1 = await requestPasswordResetEmail('user@example.com', {
    supabaseClient: sbReset,
    appBaseUrl: 'https://subern.app',
    nowMs: 100000,
  });
  assert.equal(r1.ok, true);
  assert.equal(r1.message, 'If this email has an account, we sent a link.');
  assert.equal(calls[0].opts.redirectTo, 'https://subern.app/reset-password');

  // Second request within 60s blocked by cooldown
  const r2 = await requestPasswordResetEmail('user@example.com', {
    supabaseClient: sbReset,
    appBaseUrl: 'https://subern.app',
    nowMs: 115000,
  });
  assert.equal(r2.ok, false);
  assert.equal(r2.errorType, 'cooldown');
  assert.equal(r2.retryAfterSec, 45);

  assert.equal(validateNewPasswordStrength('short', 'short').valid, false);
  assert.equal(validateNewPasswordStrength('alllettersonly', 'alllettersonly').valid, false);
  assert.equal(validateNewPasswordStrength('GoodPass9!', 'Different9!').valid, false);
  assert.equal(validateNewPasswordStrength('StrongPass99!', 'StrongPass99!').valid, true);

  // Atomic password change: rolls back vault_accounts if updateUser fails!
  const { masterKey } = await generateRecoveryAndMasterKey();
  const oldWrapped = await wrapMasterKey(masterKey, 'OldPass123!');
  const keyCheck = await createKeyCheck(masterKey);
  const sbFailAuth = createMockSupabase({
    vaultRow: { user_id: 'u-1', wrapped_master_key: oldWrapped, key_check: keyCheck, key_version: 1 },
    updateUserError: { status: 500, message: 'Auth service failed' },
  });
  const chFail = await atomicChangePassword({
    supabaseClient: sbFailAuth,
    userId: 'u-1',
    currentPassword: 'OldPass123!',
    newPassword: 'NewPass456!',
  });
  assert.equal(chFail.ok, false);
  assert.equal(chFail.rolledBack, true);
  assert.equal(sbFailAuth.getRow().wrapped_master_key, oldWrapped);
  assert.equal(sbFailAuth.getRow().key_version, 1);

  // Atomic password change success keeps previous_wrapped_master_key for 24h
  const sbOkAuth = createMockSupabase({
    vaultRow: { user_id: 'u-1', wrapped_master_key: oldWrapped, key_check: keyCheck, key_version: 1 },
  });
  const chOk = await atomicChangePassword({
    supabaseClient: sbOkAuth,
    userId: 'u-1',
    currentPassword: 'OldPass123!',
    newPassword: 'NewPass456!',
  });
  assert.equal(chOk.ok, true);
  assert.equal(sbOkAuth.getRow().key_version, 2);
  assert.equal(sbOkAuth.getRow().previous_wrapped_master_key, oldWrapped);
  const unwrappedNew = await unwrapMasterKey(sbOkAuth.getRow().wrapped_master_key, 'NewPass456!');
  assert.deepEqual(unwrappedNew, masterKey);

  // Re-wrap after email reset preserves master key
  const rw = await rewrapMasterKeyAfterReset({
    supabaseClient: sbOkAuth,
    userId: 'u-1',
    masterKey,
    newPassword: 'ResetPass789!',
    existingKeyCheck: keyCheck,
  });
  assert.equal(rw.ok, true);
  assert.deepEqual(await unwrapMasterKey(sbOkAuth.getRow().wrapped_master_key, 'ResetPass789!'), masterKey);

  // Easy Recovery CANNOT be enabled silently
  await assert.rejects(
    () => toggleEasyRecovery({ enabled: true, explicitUserConsent: false, masterKeyBytes: masterKey }),
    /explicit user consent/i
  );

  // Branded cream & deep red email templates + conditional Privacy Policy paragraph exist
  const resetTpl = fs.readFileSync('supabase/email-templates/reset-password.html', 'utf8');
  const confirmTpl = fs.readFileSync('supabase/email-templates/confirm-signup.html', 'utf8');
  assert.ok(resetTpl.includes('#FAF5ED') && resetTpl.includes('#8F2426') && resetTpl.includes('{{ .ConfirmationURL }}'));
  assert.ok(confirmTpl.includes('#FAF5ED') && confirmTpl.includes('#8F2426') && confirmTpl.includes('{{ .ConfirmationURL }}'));
  const privHtml = fs.readFileSync('privacy.html', 'utf8');
  assert.ok(privHtml.includes('privacy-easy-recovery-clause') && privHtml.includes('class="hidden"'));
});

test('Part 8: Joining validation, failure mapping, and WelcomeMoment shown once per join', () => {
  assert.equal(isCompleteJoinCode('FAM-4F7K'), false);
  assert.equal(isCompleteJoinCode('FAM-4F7K-92QM'), true);
  assert.equal(isCompleteJoinCode('lap4f7k92qm'), true);

  assert.equal(
    mapJoinFailureReason({ reason: 'wrong_type' }, 'group'),
    'That is a laptop code. Use Join a family laptop instead.'
  );
  assert.equal(
    mapJoinFailureReason({ reason: 'wrong_type' }, 'laptop'),
    'That is a family group code. Use Join a family group instead.'
  );
  assert.ok(mapJoinFailureReason({ reason: 'expired' }).toLowerCase().includes('expired'));
  assert.ok(mapJoinFailureReason({ reason: 'full' }).toLowerCase().includes('limit'));
  assert.ok(mapJoinFailureReason({ reason: 'revoked' }).toLowerCase().includes('turned off'));
  assert.ok(mapJoinFailureReason({ reason: 'rate_limited', waitMins: 12 }).includes('12 minutes'));
  assert.ok(mapJoinFailureReason({ reason: 'offline' }).toLowerCase().includes('no internet'));

  const msg = buildWelcomeMessage({
    kind: 'laptop',
    name: "Mom's laptop",
    quotaBytes: 50 * 1024 * 1024 * 1024,
  });
  assert.equal(msg, "You're in. You can store up to 50 GB on Mom's laptop.");

  const storage = createMemoryStorage();
  assert.equal(hasShownWelcome('laptop', 'lap-1', storage), false);
  assert.equal(showWelcomeMoment({ id: 'lap-1', kind: 'laptop', name: "Mom's laptop", storage }), true);
  assert.equal(hasShownWelcome('laptop', 'lap-1', storage), true);
  // Second call for same join is a no-op (shown once per join!)
  assert.equal(showWelcomeMoment({ id: 'lap-1', kind: 'laptop', name: "Mom's laptop", storage }), false);
});
