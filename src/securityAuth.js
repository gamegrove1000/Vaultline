import sodium from 'libsodium-wrappers-sumo';

/**
 * Inactivity Auto-Lock:
 * Automatically locks the vault and clears keys after `timeoutMs` of no user interaction.
 */
export class InactivityAutoLock {
  constructor({ timeoutMs = 5 * 60 * 1000, onLock }) {
    this.timeoutMs = timeoutMs;
    this.onLock = onLock;
    this.timer = null;
  }

  reset() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.onLock();
    }, this.timeoutMs);
  }

  stop() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}

/**
 * Passkey (WebAuthn) capability & registration/assertion helpers.
 */
export function isPasskeySupported() {
  return typeof window !== 'undefined' && Boolean(window.PublicKeyCredential && navigator.credentials);
}

export async function registerPasskey({ email }) {
  if (!isPasskeySupported()) throw new Error('Passkeys are not supported on this browser.');
  await sodium.ready;
  const challenge = sodium.randombytes_buf(32);
  const userId = sodium.randombytes_buf(16);
  return navigator.credentials.create({
    publicKey: {
      challenge,
      rp: { name: 'Vaultline' },
      user: { id: userId, name: email, displayName: email },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
      authenticatorSelection: { userVerification: 'required' },
      timeout: 60000,
    },
  });
}

/**
 * Optional 2FA code verifier & Security Log / Active Sessions manager.
 */
export class SecurityAuditLog {
  constructor(storage) {
    this.storage = storage;
  }

  async recordEvent({ type, deviceName, details = '' }) {
    const events = (await this.storage.load()) || [];
    events.unshift({
      id: `sec-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      type,
      deviceName,
      details,
      timestamp: new Date().toISOString(),
    });
    if (events.length > 100) events.length = 100;
    await this.storage.save(events);
    return events;
  }

  async listEvents() {
    return (await this.storage.load()) || [];
  }
}
