import { Capacitor, registerPlugin } from '@capacitor/core';

const VaultBiometric = registerPlugin('VaultBiometric');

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

export async function saveBiometricPassword(password) {
  if (!Capacitor.isNativePlatform() || !password) return false;
  try {
    const status = await getBiometricStatus();
    if (!status.available) return false;
    await VaultBiometric.saveSecret({ secret: password });
    return true;
  } catch {
    return false;
  }
}

export async function unlockWithBiometricPrompt() {
  if (!Capacitor.isNativePlatform()) {
    throw new Error('Biometrics not available on web.');
  }
  const res = await VaultBiometric.unlockWithPrompt({
    title: 'Unlock your photos',
    subtitle: 'Use your fingerprint or face',
  });
  return res.secret;
}

export async function clearBiometricPassword() {
  if (!Capacitor.isNativePlatform()) return;
  try {
    await VaultBiometric.clearSecret();
  } catch {
    // ignore
  }
}
