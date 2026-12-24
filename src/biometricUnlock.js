import sodium from 'libsodium-wrappers-sumo';
import { Capacitor, registerPlugin } from '@capacitor/core';

const VaultBiometric = registerPlugin('VaultBiometric');

export const AUTO_LOCK_STORAGE_KEY = 'subern_autolock_minutes_v1';
export const DEFAULT_AUTO_LOCK_MINUTES = 5;

export function getAutoLockMinutes() {
  try {
    if (typeof localStorage === 'undefined') return DEFAULT_AUTO_LOCK_MINUTES;
    const raw = localStorage.getItem(AUTO_LOCK_STORAGE_KEY);
    if (raw === null) return DEFAULT_AUTO_LOCK_MINUTES;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : DEFAULT_AUTO_LOCK_MINUTES;
  } catch {
    return DEFAULT_AUTO_LOCK_MINUTES;
  }
}

export function setAutoLockMinutes(minutes) {
  const n = Number(minutes);
  const clean = Number.isFinite(n) && n >= 0 ? n : DEFAULT_AUTO_LOCK_MINUTES;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(AUTO_LOCK_STORAGE_KEY, String(clean));
    }
  } catch {
    // ignore
  }
  return clean;
}

export function shouldAutoLockAfterBackground(awayMs, settingMinutes = getAutoLockMinutes()) {
  if (!settingMinutes || settingMinutes <= 0) return false;
  return Number(awayMs || 0) >= settingMinutes * 60 * 1000;
}

/**
 * PART 3: Locked is NOT signed out!
 * Determines which screen to show based on session & in-memory master key state:
 * - 'loading'     : initial getSession() still running (NEVER redirect to login!)
 * - 'login'       : no valid Supabase session
 * - 'repair_keys' : signed in, but vault_accounts row is missing -> show 12-Keys repair flow
 * - 'lock'        : valid session, no master key in memory -> show LOCK screen (closed vault door)
 * - 'unlocked'    : valid session AND master key in memory -> show app
 */
export function resolveScreenState({
  sessionLoading = false,
  session = null,
  accountKey = null,
  missingVaultAccount = false,
} = {}) {
  if (sessionLoading) return 'loading';
  if (!session) return 'login';
  if (missingVaultAccount) return 'repair_keys';
  if (!accountKey) return 'lock';
  return 'unlocked';
}

export async function getBiometricStatus() {
  if (!Capacitor.isNativePlatform()) {
    return { available: false, hasSaved: false };
  }
  try {
    return await VaultBiometric.isAvailable();
  } catch {
    return { available: false, hasSaved: false };
  }
}

/**
 * Wraps ONLY the 32-byte master key in Android Keystore (never a password or plaintext key).
 */
export async function saveBiometricMasterKey(masterKeyBytes) {
  if (!Capacitor.isNativePlatform() || !(masterKeyBytes instanceof Uint8Array) || masterKeyBytes.length !== 32) {
    return false;
  }
  try {
    const status = await getBiometricStatus();
    if (!status.available) return false;
    await sodium.ready;
    const masterKeyB64 = sodium.to_base64(masterKeyBytes);
    await VaultBiometric.saveWrappedMasterKey({
      masterKeyB64,
      title: 'Enable fingerprint unlock',
      subtitle: 'Use your fingerprint or device PIN to unlock Subern',
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Prompts biometric/device credential and returns the unwrapped 32-byte master key Uint8Array.
 */
export async function unlockMasterKeyWithBiometric() {
  if (!Capacitor.isNativePlatform()) {
    throw new Error('Biometrics not available on web.');
  }
  const res = await VaultBiometric.unlockMasterKeyWithPrompt({
    title: 'Unlock Subern',
    subtitle: 'Use your fingerprint or device PIN',
  });
  if (!res?.masterKeyB64) {
    throw new Error('Could not read saved key.');
  }
  await sodium.ready;
  return sodium.from_base64(res.masterKeyB64);
}

/**
 * Wipes the Android Keystore-wrapped master key (called on explicit Sign out).
 */
export async function clearBiometricMasterKey() {
  if (!Capacitor.isNativePlatform()) return;
  try {
    await VaultBiometric.clearSecret();
  } catch {
    // ignore
  }
}
