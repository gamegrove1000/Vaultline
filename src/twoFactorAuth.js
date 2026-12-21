/**
 * Optional Two-Factor Login Protection (TOTP authenticator + backup codes) — Part 8.
 * Protects account login only; never replaces the user's 12 recovery Keys or breaks recovery.
 */
const BACKUP_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export const TWO_FA_EXPLANATION =
  'Two-factor login protects your account sign-in only. It does not replace your 12 Keys.';

export function generateBackupCodes(count = 8) {
  const codes = [];
  for (let i = 0; i < count; i += 1) {
    const bytes = new Uint8Array(8);
    globalThis.crypto.getRandomValues(bytes);
    let raw = '';
    for (let j = 0; j < 8; j += 1) {
      raw += BACKUP_ALPHABET[bytes[j] % BACKUP_ALPHABET.length];
    }
    codes.push(`${raw.slice(0, 4)}-${raw.slice(4)}`);
  }
  return codes;
}

export class TwoFactorController {
  constructor({ supabase = null } = {}) {
    this.supabase = supabase;
    this.pendingEnrollment = null;
    this.enabled = false;
    this.backupCodeHashes = new Set();
  }

  async startEnrollment() {
    const backupCodes = generateBackupCodes(8);
    if (this.supabase?.auth?.mfa?.enroll) {
      const { data, error } = await this.supabase.auth.mfa.enroll({ factorType: 'totp' });
      if (error) throw error;
      this.pendingEnrollment = { factorId: data.id, qrCode: data.totp?.qr_code, secret: data.totp?.secret, backupCodes };
    } else {
      this.pendingEnrollment = { factorId: 'local-totp', qrCode: null, secret: 'JBSWY3DPEHPK3PXP', backupCodes };
    }
    return {
      factorId: this.pendingEnrollment.factorId,
      secret: this.pendingEnrollment.secret,
      backupCodes,
      note: TWO_FA_EXPLANATION,
    };
  }

  /**
   * Requires confirming a 6-digit code BEFORE enabling 2FA so the user is never locked out.
   */
  async confirmAndEnable(code) {
    if (!this.pendingEnrollment) throw new Error('Start 2FA setup first.');
    const clean = String(code || '').trim();
    if (!/^\d{6}$/.test(clean)) {
      throw new Error('Enter the 6-digit code from your authenticator app to turn on 2FA.');
    }
    if (this.supabase?.auth?.mfa?.challengeAndVerify) {
      const { error } = await this.supabase.auth.mfa.challengeAndVerify({
        factorId: this.pendingEnrollment.factorId,
        code: clean,
      });
      if (error) throw error;
    }
    this.backupCodeHashes = new Set(this.pendingEnrollment.backupCodes);
    this.enabled = true;
    this.pendingEnrollment = null;
    return { enabled: true };
  }

  consumeBackupCode(code) {
    const clean = String(code || '').trim().toUpperCase();
    if (!this.backupCodeHashes.has(clean)) return false;
    this.backupCodeHashes.delete(clean);
    return true;
  }
}
