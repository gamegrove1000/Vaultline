import sodium from 'libsodium-wrappers-sumo';
import {
  generateRecoveryAndMasterKey,
  recoveryPhraseToMasterKey,
  wrapMasterKey,
  unwrapMasterKey,
  createKeyCheck,
  verifyMasterKey,
} from './crypto.js';
import { supabase, logAuthEvent } from './supabaseClient.js';

export const RECOVERY_DEFAULT = 'private';
export const LEGACY_ACCOUNT_MIRROR_KEY = 'vaultline_accounts_v1';
export const EASY_RECOVERY_CONSENT_TEXT =
  'We can help you get your photos back, which means our service could technically unlock them. They are still locked from other people.';
export const RESET_EMAIL_COOLDOWN_MS = 60 * 1000;

export function getAppBaseUrl() {
  const fromVite = typeof import.meta !== 'undefined' && import.meta.env?.VITE_APP_BASE_URL;
  const fromProcess = typeof process !== 'undefined' && process.env?.APP_BASE_URL;
  const fromWindow =
    typeof window !== 'undefined' && window.location?.origin && /^https?:\/\//i.test(window.location.origin)
      ? window.location.origin
      : '';
  return String(fromVite || fromProcess || fromWindow || 'https://subern.app').replace(/\/$/, '');
}

export async function computeRecoveryAuthHash(masterKeyBytes) {
  const hex = [...masterKeyBytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  const buf = new TextEncoder().encode(`vaultline-recovery-auth-v1:${hex}`);
  const dig = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(dig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * PART 4: Plain, real error classifier (never exposes raw internals).
 */
export function classifyAuthError(err, { online = typeof navigator === 'undefined' ? true : navigator.onLine } = {}) {
  const msg = String(err?.message || err?.error_description || err || '');
  const lower = msg.toLowerCase();
  const status = Number(err?.status || 0);

  if (
    online === false ||
    err?.name === 'TypeError' ||
    /failed to fetch|networkerror|network request failed|load failed|offline|enotfound|econnrefused|etimedout/i.test(lower)
  ) {
    return {
      errorType: 'offline',
      message: 'No internet. Check your connection and try again.',
      retryable: true,
      canResend: false,
      canReport: false,
      retryAfterSec: 0,
    };
  }

  if (/email not confirmed|email_not_confirmed|confirm your email/i.test(lower)) {
    return {
      errorType: 'email_not_confirmed',
      message: 'Please confirm your email first.',
      retryable: false,
      canResend: true,
      canReport: false,
      retryAfterSec: 0,
    };
  }

  if (status === 429 || /too many|rate limit|over_request_rate_limit|for security purposes/i.test(lower)) {
    const matchSec = lower.match(/(\d+)\s*(?:second|sec|s\b)/);
    const matchMin = lower.match(/(\d+)\s*(?:minute|min)/);
    const retryAfterSec = matchSec
      ? Math.max(5, Number(matchSec[1]))
      : matchMin
      ? Math.max(60, Number(matchMin[1]) * 60)
      : Number(err?.retryAfterSec || 60);
    return {
      errorType: 'rate_limited',
      message: `Too many tries. Please wait ${retryAfterSec} seconds.`,
      retryable: false,
      canResend: false,
      canReport: false,
      retryAfterSec,
    };
  }

  if (
    status === 400 ||
    status === 401 ||
    /invalid login credentials|wrong email or password|invalid_credentials|wrong password|invalid password/i.test(lower)
  ) {
    return {
      errorType: 'invalid_credentials',
      message: 'Wrong email or password. Check both and try again.',
      retryable: false,
      canResend: false,
      canReport: false,
      retryAfterSec: 0,
    };
  }

  return {
    errorType: 'server_error',
    message: 'Something went wrong on our side. Try again, or send a report.',
    retryable: true,
    canResend: false,
    canReport: true,
    retryAfterSec: 0,
  };
}

/**
 * PART 1: One-time safe migration of any legacy localStorage account mirror (`vaultline_accounts_v1`).
 * Never used as a sign-in fallback! Uploads to Supabase vault_accounts, reads back to verify,
 * and ONLY THEN deletes the local copy.
 */
export async function migrateLegacyLocalAccountMirror({
  supabaseClient = supabase,
  userId,
  email,
  storage = typeof localStorage !== 'undefined' ? localStorage : null,
} = {}) {
  if (!storage || !supabaseClient || !userId) {
    return { migrated: false, deletedLocal: false, reason: 'nothing_to_migrate' };
  }
  const raw = storage.getItem(LEGACY_ACCOUNT_MIRROR_KEY);
  if (!raw) return { migrated: false, deletedLocal: false, reason: 'no_legacy_mirror' };

  let parsed = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    storage.removeItem(LEGACY_ACCOUNT_MIRROR_KEY);
    return { migrated: false, deletedLocal: true, reason: 'corrupt_mirror_cleared' };
  }

  const normalizedEmail = String(email || '').trim().toLowerCase();
  const localRec = parsed?.[normalizedEmail] || parsed?.[email];
  if (!localRec?.wrappedMasterKey || !localRec?.keyCheck) {
    if (!parsed || Object.keys(parsed).length === 0) {
      storage.removeItem(LEGACY_ACCOUNT_MIRROR_KEY);
      return { migrated: false, deletedLocal: true, reason: 'empty_mirror_cleared' };
    }
    return { migrated: false, deletedLocal: false, reason: 'no_matching_email' };
  }

  // 1. Check if Supabase already has a valid vault_accounts record
  const { data: existing, error: fetchErr } = await supabaseClient
    .from('vault_accounts')
    .select('user_id, wrapped_master_key, key_check')
    .eq('user_id', userId)
    .maybeSingle();

  if (fetchErr) {
    return { migrated: false, deletedLocal: false, reason: 'supabase_read_failed', error: fetchErr.message };
  }

  if (!existing) {
    // 2. Upload legacy record to Supabase
    const { error: upsertErr } = await supabaseClient.from('vault_accounts').upsert({
      user_id: userId,
      wrapped_master_key: localRec.wrappedMasterKey,
      key_check: localRec.keyCheck,
      key_version: 1,
      updated_at: new Date().toISOString(),
    });
    if (upsertErr) {
      return { migrated: false, deletedLocal: false, reason: 'upload_failed', error: upsertErr.message };
    }

    // 3. Read back to verify before deleting local copy
    const { data: verified, error: verifyErr } = await supabaseClient
      .from('vault_accounts')
      .select('user_id, wrapped_master_key, key_check')
      .eq('user_id', userId)
      .single();

    if (
      verifyErr ||
      !verified ||
      verified.wrapped_master_key !== localRec.wrappedMasterKey ||
      verified.key_check !== localRec.keyCheck
    ) {
      return { migrated: false, deletedLocal: false, reason: 'verify_readback_failed' };
    }
  }

  // 4. Verified in Supabase — delete the local copy!
  delete parsed[normalizedEmail];
  if (email && email !== normalizedEmail) delete parsed[email];
  if (Object.keys(parsed).length === 0) {
    storage.removeItem(LEGACY_ACCOUNT_MIRROR_KEY);
  } else {
    storage.setItem(LEGACY_ACCOUNT_MIRROR_KEY, JSON.stringify(parsed));
  }
  logAuthEvent('LEGACY_MIRROR_MIGRATED', 'verified and removed local copy');
  return { migrated: true, deletedLocal: true, reason: 'migrated_and_verified' };
}

/**
 * PART 1: Atomic Signup
 * 1. Generate 12-word recovery phrase + masterKey + wrappedMasterKey + keyCheck
 * 2. Create Supabase auth user
 * 3. Save vault_accounts key record
 * 4. Read back vault_accounts and verify it matches byte-for-byte
 * 5. ONLY THEN return { ok: true, phrase, masterKey, user, session } so the UI shows the Keys.
 * On any failure, cleans up (rolls back) so no half-made account/session is left behind.
 */
export async function atomicSignup({
  email,
  password,
  supabaseClient = supabase,
  onRollbackHalfMadeAccount = null,
} = {}) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) {
    return { ok: false, errorType: 'validation', message: 'Enter a valid email address.' };
  }
  if (!password || password.length < 6) {
    return { ok: false, errorType: 'validation', message: 'Choose a password with at least 6 characters.' };
  }
  if (!supabaseClient?.auth) {
    return { ok: false, errorType: 'server_error', message: 'Account service is not configured.' };
  }

  const { phrase, masterKey } = await generateRecoveryAndMasterKey();
  const wrappedMasterKey = await wrapMasterKey(masterKey, password);
  const keyCheck = await createKeyCheck(masterKey);
  const recoveryAuthHash = await computeRecoveryAuthHash(masterKey);

  // Step 1: Create auth user (retry once on transient network error)
  let signUpRes = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      signUpRes = await supabaseClient.auth.signUp({
        email: cleanEmail,
        password,
        options: { emailRedirectTo: `${getAppBaseUrl()}/index.html` },
      });
      if (!signUpRes.error) break;
      const classified = classifyAuthError(signUpRes.error);
      if (classified.errorType !== 'offline' || attempt === 1) {
        await sodium.ready;
        sodium.memzero(masterKey);
        return { ok: false, ...classified };
      }
    } catch (err) {
      const classified = classifyAuthError(err);
      if (classified.errorType !== 'offline' || attempt === 1) {
        await sodium.ready;
        sodium.memzero(masterKey);
        return { ok: false, ...classified };
      }
    }
    await new Promise((r) => setTimeout(r, 350));
  }

  const user = signUpRes?.data?.user || null;
  const session = signUpRes?.data?.session || null;
  if (!user?.id) {
    await sodium.ready;
    sodium.memzero(masterKey);
    return {
      ok: false,
      errorType: 'server_error',
      message: 'Could not create your account. Tap to try again.',
      retryable: true,
    };
  }

  // Step 2: Save vault_accounts record
  const cleanupOnFailure = async (reason) => {
    logAuthEvent('SIGNUP_ROLLBACK', reason);
    try {
      if (typeof onRollbackHalfMadeAccount === 'function') {
        await onRollbackHalfMadeAccount({ userId: user.id, session });
      }
      await supabaseClient.auth.signOut({ scope: 'local' }).catch(() => {});
    } catch {
      // ignore rollback cleanup errors
    }
    await sodium.ready;
    sodium.memzero(masterKey);
  };

  try {
    const { error: saveErr } = await supabaseClient.from('vault_accounts').upsert({
      user_id: user.id,
      wrapped_master_key: wrappedMasterKey,
      key_check: keyCheck,
      key_version: 1,
      recovery_mode: RECOVERY_DEFAULT,
      updated_at: new Date().toISOString(),
    });
    if (saveErr) {
      await cleanupOnFailure('save_key_record_failed');
      return {
        ok: false,
        errorType: 'server_error',
        message: 'Could not finish saving your account keys. Tap to try again.',
        retryable: true,
      };
    }

    // Step 3: Read back to verify before showing Keys!
    const { data: verified, error: readErr } = await supabaseClient
      .from('vault_accounts')
      .select('user_id, wrapped_master_key, key_check')
      .eq('user_id', user.id)
      .single();

    if (
      readErr ||
      !verified ||
      verified.wrapped_master_key !== wrappedMasterKey ||
      verified.key_check !== keyCheck
    ) {
      await cleanupOnFailure('readback_mismatch');
      return {
        ok: false,
        errorType: 'server_error',
        message: 'Could not verify your saved account keys. Tap to try again.',
        retryable: true,
      };
    }

    logAuthEvent('SIGNUP_ATOMIC_OK', 'verified key record');
    return {
      ok: true,
      user,
      session,
      phrase,
      masterKey,
      wrappedMasterKey,
      keyCheck,
      recoveryAuthHash,
      emailConfirmationRequired: !session,
    };
  } catch (err) {
    await cleanupOnFailure('exception');
    return { ok: false, ...classifyAuthError(err) };
  }
}

/**
 * PART 4: Sign in against Supabase ONLY (no localStorage fallback, no in-memory lockout)
 * with automatic single retry on network failure.
 */
export async function signInWithRetry({
  email,
  password,
  supabaseClient = supabase,
} = {}) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !password) {
    return {
      ok: false,
      errorType: 'validation',
      message: 'Enter your email and password.',
    };
  }
  if (!supabaseClient?.auth) {
    return {
      ok: false,
      errorType: 'server_error',
      message: 'Something went wrong on our side. Try again, or send a report.',
      canReport: true,
    };
  }

  let lastResult = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const { data, error } = await supabaseClient.auth.signInWithPassword({
        email: cleanEmail,
        password,
      });
      if (!error && data?.user) {
        logAuthEvent('SIGN_IN_OK', attempt > 0 ? 'succeeded on retry' : 'ok');
        // One-time safe migration of any legacy localStorage mirror
        await migrateLegacyLocalAccountMirror({
          supabaseClient,
          userId: data.user.id,
          email: cleanEmail,
        }).catch(() => {});

        // Fetch vault_accounts from Supabase (ONLY source of truth)
        const { data: accRow, error: accErr } = await supabaseClient
          .from('vault_accounts')
          .select('user_id, wrapped_master_key, key_check, key_version, previous_wrapped_master_key, previous_wrapped_expires_at, recovery_mode')
          .eq('user_id', data.user.id)
          .maybeSingle();

        if (accErr) {
          return { ok: false, ...classifyAuthError(accErr) };
        }
        return {
          ok: true,
          user: data.user,
          session: data.session,
          vaultAccount: accRow || null,
          missingVaultAccount: !accRow,
        };
      }
      lastResult = classifyAuthError(error);
      if (lastResult.errorType !== 'offline' || attempt === 1) {
        logAuthEvent('SIGN_IN_FAIL', lastResult.errorType);
        return { ok: false, ...lastResult };
      }
    } catch (err) {
      lastResult = classifyAuthError(err);
      if (lastResult.errorType !== 'offline' || attempt === 1) {
        logAuthEvent('SIGN_IN_FAIL', lastResult.errorType);
        return { ok: false, ...lastResult };
      }
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  return { ok: false, ...(lastResult || classifyAuthError(new Error('Unknown error'))) };
}

export async function resendConfirmationEmail(email, { supabaseClient = supabase } = {}) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !supabaseClient?.auth?.resend) {
    return { ok: false, message: 'Enter your email address first.' };
  }
  try {
    const { error } = await supabaseClient.auth.resend({
      type: 'signup',
      email: cleanEmail,
      options: { emailRedirectTo: `${getAppBaseUrl()}/index.html` },
    });
    if (error) return { ok: false, ...classifyAuthError(error) };
    return { ok: true, message: 'Confirmation email sent. Check your inbox.' };
  } catch (err) {
    return { ok: false, ...classifyAuthError(err) };
  }
}

/**
 * PART 5.1: Request password reset email with 60-second cooldown and non-enumerating message.
 */
const lastResetRequestByEmail = new Map();

export function resetEmailCooldownForTests() {
  lastResetRequestByEmail.clear();
}

export async function requestPasswordResetEmail(
  email,
  { supabaseClient = supabase, appBaseUrl = getAppBaseUrl(), nowMs = Date.now() } = {}
) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) {
    return { ok: false, errorType: 'validation', message: 'Enter a valid email address.' };
  }

  const lastAt = lastResetRequestByEmail.get(cleanEmail) || 0;
  const elapsed = nowMs - lastAt;
  if (lastAt && elapsed < RESET_EMAIL_COOLDOWN_MS) {
    const waitSec = Math.max(1, Math.ceil((RESET_EMAIL_COOLDOWN_MS - elapsed) / 1000));
    return {
      ok: false,
      errorType: 'cooldown',
      retryAfterSec: waitSec,
      message: `Please wait ${waitSec} seconds before requesting another link.`,
    };
  }

  lastResetRequestByEmail.set(cleanEmail, nowMs);
  const redirectTo = `${String(appBaseUrl).replace(/\/$/, '')}/reset-password`;

  if (supabaseClient?.auth?.resetPasswordForEmail) {
    try {
      await supabaseClient.auth.resetPasswordForEmail(cleanEmail, { redirectTo });
    } catch {
      // Intentionally still return the non-enumerating confirmation unless offline
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        lastResetRequestByEmail.delete(cleanEmail);
        return { ok: false, ...classifyAuthError(new Error('offline'), { online: false }) };
      }
    }
  }

  logAuthEvent('RESET_EMAIL_REQUESTED', 'cooldown 60s');
  return {
    ok: true,
    redirectTo,
    cooldownSec: 60,
    message: 'If this email has an account, we sent a link.',
  };
}

/**
 * PART 5.2: Password strength & match validator for /reset-password and password change.
 */
export function validateNewPasswordStrength(password, confirmPassword) {
  const pw = String(password || '');
  const confirm = String(confirmPassword || '');
  if (pw.length < 8) {
    return { valid: false, strength: 'weak', message: 'Use at least 8 characters.' };
  }
  const hasLetter = /[A-Za-z]/.test(pw);
  const hasNumberOrSymbol = /[0-9!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?]/.test(pw);
  if (!hasLetter || !hasNumberOrSymbol) {
    return {
      valid: false,
      strength: 'weak',
      message: 'Include at least one letter and one number or symbol.',
    };
  }
  if (pw !== confirm) {
    return { valid: false, strength: 'mismatch', message: 'Passwords do not match.' };
  }
  const strong = pw.length >= 12 && /[A-Z]/.test(pw) && /[a-z]/.test(pw) && /[0-9]/.test(pw);
  return {
    valid: true,
    strength: strong ? 'strong' : 'good',
    message: strong ? 'Strong password.' : 'Good password.',
  };
}

/**
 * PART 5.6: Atomic Password Change
 * 1. Unwrap masterKey using currentPassword.
 * 2. Re-wrap masterKey using newPassword.
 * 3. Save new wrapped_master_key to vault_accounts with optimistic key_version check,
 *    keeping previous_wrapped_master_key for 24 hours.
 * 4. Call supabase.auth.updateUser({ password: newPassword }).
 * 5. If updateUser fails, roll back vault_accounts to the previous wrapped_master_key & key_version!
 */
export async function atomicChangePassword({
  supabaseClient = supabase,
  userId,
  currentPassword,
  newPassword,
} = {}) {
  if (!supabaseClient?.auth || !userId) {
    return { ok: false, message: 'Sign in first to change your password.' };
  }

  const { data: currentRow, error: loadErr } = await supabaseClient
    .from('vault_accounts')
    .select('user_id, wrapped_master_key, key_check, key_version')
    .eq('user_id', userId)
    .single();

  if (loadErr || !currentRow) {
    return { ok: false, message: 'Account key record not found.' };
  }

  let masterKey;
  try {
    masterKey = await unwrapMasterKey(currentRow.wrapped_master_key, currentPassword);
  } catch {
    return { ok: false, errorType: 'invalid_credentials', message: 'Current password is incorrect.' };
  }

  const expectedVersion = Number(currentRow.key_version || 1);
  const nextVersion = expectedVersion + 1;
  const previousExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  const newWrappedMasterKey = await wrapMasterKey(masterKey, newPassword);

  try {
    // Step 1: Save re-wrapped key with version check and 24-hour previous backup
    const { data: updatedRows, error: dbErr } = await supabaseClient
      .from('vault_accounts')
      .update({
        wrapped_master_key: newWrappedMasterKey,
        key_version: nextVersion,
        previous_wrapped_master_key: currentRow.wrapped_master_key,
        previous_wrapped_expires_at: previousExpiresAt,
        updated_at: new Date().toISOString(),
      })
      .eq('user_id', userId)
      .eq('key_version', expectedVersion)
      .select('key_version');

    if (dbErr || !updatedRows || updatedRows.length === 0) {
      return {
        ok: false,
        errorType: 'version_conflict',
        message: 'Your account keys were updated elsewhere. Please try again.',
      };
    }

    // Step 2: Update Supabase Auth login password
    const { error: authErr } = await supabaseClient.auth.updateUser({ password: newPassword });
    if (authErr) {
      // ROLL BACK vault_accounts so login password and wrapped_master_key NEVER diverge!
      await supabaseClient
        .from('vault_accounts')
        .update({
          wrapped_master_key: currentRow.wrapped_master_key,
          key_version: expectedVersion,
          updated_at: new Date().toISOString(),
        })
        .eq('user_id', userId)
        .eq('key_version', nextVersion);

      logAuthEvent('PASSWORD_CHANGE_ROLLED_BACK', 'auth updateUser failed');
      return { ok: false, ...classifyAuthError(authErr), rolledBack: true };
    }

    logAuthEvent('PASSWORD_CHANGE_ATOMIC_OK', `v${nextVersion}`);
    return {
      ok: true,
      keyVersion: nextVersion,
      previousWrappedExpiresAt: previousExpiresAt,
      message: 'Password changed. Your photos stay locked with your same key.',
    };
  } finally {
    await sodium.ready;
    sodium.memzero(masterKey);
  }
}

/**
 * PART 3: Repair flow when a signed-in user is missing their vault_accounts row.
 * Restores masterKey from 12 Keys, wraps with password, saves to vault_accounts, and verifies read-back.
 */
export async function repairMissingVaultAccount({
  supabaseClient = supabase,
  userId,
  phrase,
  password,
} = {}) {
  if (!supabaseClient || !userId) {
    return { ok: false, message: 'Sign in first to repair your keys.' };
  }
  let masterKey;
  try {
    masterKey = await recoveryPhraseToMasterKey(phrase);
  } catch {
    return { ok: false, message: 'Those 12 words are not valid Keys. Check spelling and try again.' };
  }

  const wrappedMasterKey = await wrapMasterKey(masterKey, password);
  const keyCheck = await createKeyCheck(masterKey);

  const { error: upsertErr } = await supabaseClient.from('vault_accounts').upsert({
    user_id: userId,
    wrapped_master_key: wrappedMasterKey,
    key_check: keyCheck,
    key_version: 1,
    recovery_mode: RECOVERY_DEFAULT,
    updated_at: new Date().toISOString(),
  });
  if (upsertErr) {
    await sodium.ready;
    sodium.memzero(masterKey);
    return { ok: false, ...classifyAuthError(upsertErr) };
  }

  const { data: verified, error: readErr } = await supabaseClient
    .from('vault_accounts')
    .select('user_id, wrapped_master_key, key_check')
    .eq('user_id', userId)
    .single();

  if (readErr || !verified || verified.wrapped_master_key !== wrappedMasterKey) {
    await sodium.ready;
    sodium.memzero(masterKey);
    return { ok: false, message: 'Could not verify repaired keys. Tap to try again.' };
  }

  logAuthEvent('VAULT_ACCOUNT_REPAIRED', 'restored from 12 Keys');
  return { ok: true, masterKey, wrappedMasterKey, keyCheck };
}

/**
 * PART 5.4: Re-wrap masterKey with newPassword after an email password reset
 * (either from trusted device Keystore masterKey OR from 12 Keys).
 */
export async function rewrapMasterKeyAfterReset({
  supabaseClient = supabase,
  userId,
  masterKey,
  newPassword,
  existingKeyCheck = null,
} = {}) {
  if (!supabaseClient || !userId || !masterKey || !newPassword) {
    return { ok: false, message: 'Missing required details to re-lock your key.' };
  }
  if (existingKeyCheck) {
    const valid = await verifyMasterKey(masterKey, existingKeyCheck);
    if (!valid) {
      return { ok: false, message: 'Those 12 Keys do not match this account.' };
    }
  }
  const { data: currentRow } = await supabaseClient
    .from('vault_accounts')
    .select('wrapped_master_key, key_version, key_check')
    .eq('user_id', userId)
    .maybeSingle();

  const nextVersion = Number(currentRow?.key_version || 1) + 1;
  const newWrapped = await wrapMasterKey(masterKey, newPassword);
  const keyCheck = currentRow?.key_check || (await createKeyCheck(masterKey));
  const prevExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

  const { error } = await supabaseClient.from('vault_accounts').upsert({
    user_id: userId,
    wrapped_master_key: newWrapped,
    key_check: keyCheck,
    key_version: nextVersion,
    previous_wrapped_master_key: currentRow?.wrapped_master_key || null,
    previous_wrapped_expires_at: currentRow?.wrapped_master_key ? prevExpiresAt : null,
    updated_at: new Date().toISOString(),
  });
  if (error) return { ok: false, ...classifyAuthError(error) };

  logAuthEvent('KEY_REWRAPPED_AFTER_RESET', `v${nextVersion}`);
  return { ok: true, keyVersion: nextVersion };
}

/**
 * PART 5.5: Easy Recovery preference (OFF by default, NEVER enabled silently).
 */
const EASY_RECOVERY_LOCAL_KEY = 'subern_easy_recovery_enabled_v1';

export function isEasyRecoveryEnabledLocal() {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(EASY_RECOVERY_LOCAL_KEY) === 'true';
  } catch {
    return false;
  }
}

export function setEasyRecoveryLocalFlag(enabled) {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(EASY_RECOVERY_LOCAL_KEY, enabled ? 'true' : 'false');
    }
  } catch {
    // ignore
  }
}

export async function toggleEasyRecovery({
  enabled,
  explicitUserConsent = false,
  masterKeyBytes = null,
  supabaseClient = supabase,
} = {}) {
  if (enabled && !explicitUserConsent) {
    throw new Error('Easy Recovery requires explicit user consent and can never be enabled silently.');
  }
  if (!supabaseClient?.auth) {
    return { ok: false, message: 'Sign in first to change Easy Recovery.' };
  }
  const { data: sessData } = await supabaseClient.auth.getSession();
  const token = sessData?.session?.access_token;
  if (!token) return { ok: false, message: 'Sign in first to change Easy Recovery.' };

  if (enabled) {
    if (!masterKeyBytes) {
      return { ok: false, message: 'Unlock your photos first before turning on Easy Recovery.' };
    }
    await sodium.ready;
    const masterKeyB64 = sodium.to_base64(masterKeyBytes);
    const { data, error } = await supabaseClient.functions.invoke('easy-recovery', {
      body: { action: 'enable', master_key_b64: masterKeyB64, consent_acknowledged: true },
    });
    if (error || !data?.ok) {
      return { ok: false, message: error?.message || data?.message || 'Could not enable Easy Recovery.' };
    }
    setEasyRecoveryLocalFlag(true);
    logAuthEvent('EASY_RECOVERY_ENABLED', 'user consented');
    return { ok: true, enabled: true };
  } else {
    const { data, error } = await supabaseClient.functions.invoke('easy-recovery', {
      body: { action: 'disable' },
    });
    if (error || !data?.ok) {
      return { ok: false, message: error?.message || data?.message || 'Could not disable Easy Recovery.' };
    }
    setEasyRecoveryLocalFlag(false);
    logAuthEvent('EASY_RECOVERY_DISABLED', 'server copy removed');
    return { ok: true, enabled: false };
  }
}

export async function recoverMasterKeyViaEasyRecovery({ supabaseClient = supabase } = {}) {
  if (!supabaseClient?.functions) {
    return { ok: false, message: 'Easy Recovery service is unavailable.' };
  }
  const { data, error } = await supabaseClient.functions.invoke('easy-recovery', {
    body: { action: 'recover_after_email_reset' },
  });
  if (error || !data?.ok || !data?.master_key_b64) {
    return { ok: false, message: data?.message || error?.message || 'Easy Recovery is not enabled for this account.' };
  }
  await sodium.ready;
  const masterKey = sodium.from_base64(data.master_key_b64);
  logAuthEvent('EASY_RECOVERY_USED', 'master key restored after email reset');
  return { ok: true, masterKey };
}
