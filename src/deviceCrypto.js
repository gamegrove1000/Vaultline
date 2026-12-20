import sodium from 'libsodium-wrappers-sumo';

export const VALID_DEVICE_TYPES = ['web', 'phone', 'host'];
export const HEARTBEAT_TIMEOUT_MS = 60 * 1000; // 60 seconds
export const PAIRING_TTL_MS = 5 * 60 * 1000; // 5-minute pairing code expiry
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function isDeviceOnline(device, nowMs = Date.now()) {
  if (!device || device.revoked || !device.lastSeen) return false;
  const last = new Date(device.lastSeen).getTime();
  if (Number.isNaN(last)) return false;
  return nowMs - last <= HEARTBEAT_TIMEOUT_MS;
}

/**
 * Generate an X25519 keypair on this device using libsodium.
 */
export async function generateDeviceKeypair() {
  await sodium.ready;
  const { publicKey, privateKey } = sodium.crypto_box_keypair();
  return {
    publicKeyB64: sodium.to_base64(publicKey),
    privateKeyB64: sodium.to_base64(privateKey),
  };
}

/**
 * Short readable fingerprint of a device public key.
 */
export async function getKeyFingerprint(publicKeyB64) {
  await sodium.ready;
  const pub = sodium.from_base64(publicKeyB64);
  const hash = sodium.crypto_generichash(6, pub);
  return sodium.to_hex(hash).toUpperCase();
}

/**
 * Generate a 6-character pairing code using libsodium randombytes.
 */
export async function generatePairingCode() {
  await sodium.ready;
  const bytes = sodium.randombytes_buf(6);
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return code;
}

/**
 * Encrypt the 32-byte master key to a new device's public key using crypto_box_seal.
 * Only the holder of the matching private key can decrypt it.
 */
export async function sealMasterKeyForDevice(masterKey, devicePublicKeyB64) {
  await sodium.ready;
  const pub = sodium.from_base64(devicePublicKeyB64);
  const sealed = sodium.crypto_box_seal(masterKey, pub);
  return sodium.to_base64(sealed);
}

/**
 * Decrypt the sealed master key on the new device using its own keypair.
 */
export async function unsealMasterKeyForDevice(sealedB64, publicKeyB64, privateKeyB64) {
  await sodium.ready;
  const sealed = sodium.from_base64(sealedB64);
  const pub = sodium.from_base64(publicKeyB64);
  const priv = sodium.from_base64(privateKeyB64);
  try {
    return sodium.crypto_box_seal_open(sealed, pub, priv);
  } catch {
    throw new Error('Failed to decrypt master key with this device keypair.');
  }
}

/**
 * Manages paired devices and pairing sessions (server-side state never holds plain masterKey).
 */
export class DevicePairingStore {
  constructor(storage) {
    this.storage = storage;
  }

  async loadState() {
    return (await this.storage.load()) || { devices: [], pairings: {} };
  }

  async saveState(state) {
    await this.storage.save(state);
  }

  async registerOrTouchDevice(device) {
    const state = await this.loadState();
    const now = new Date().toISOString();
    const existing = state.devices.find((d) => d.id === device.id);
    if (existing) {
      existing.lastSeen = now;
      if (device.name) existing.name = device.name;
    } else {
      state.devices.push({
        id: device.id,
        name: device.name,
        type: VALID_DEVICE_TYPES.includes(device.type) ? device.type : 'web',
        publicKeyB64: device.publicKeyB64,
        lastSeen: now,
        revoked: false,
      });
    }
    await this.saveState(state);
    return state.devices;
  }

  async createPairingSession(hostDeviceId) {
    const state = await this.loadState();
    const code = await generatePairingCode();
    state.pairings[code] = {
      code,
      hostDeviceId,
      status: 'waiting_for_device',
      pendingDevice: null,
      encryptedMasterKey: null,
      createdAt: Date.now(),
    };
    await this.saveState(state);
    return state.pairings[code];
  }

  async submitPairingRequest(code, newDevice, nowMs = Date.now()) {
    const normalized = String(code || '').trim().toUpperCase();
    const state = await this.loadState();
    const session = state.pairings[normalized];
    if (!session) throw new Error('Invalid or expired pairing code.');
    if (nowMs - session.createdAt > PAIRING_TTL_MS) {
      delete state.pairings[normalized];
      await this.saveState(state);
      throw new Error('Pairing code expired. Generate a new one.');
    }
    if (session.status === 'approved' || session.status === 'completed') {
      throw new Error('This pairing code was already used.');
    }

    session.pendingDevice = {
      id: newDevice.id,
      name: newDevice.name || 'New Device',
      type: VALID_DEVICE_TYPES.includes(newDevice.type) ? newDevice.type : 'phone',
      publicKeyB64: newDevice.publicKeyB64,
    };
    session.status = 'pending_approval';
    await this.saveState(state);
    return session;
  }

  async approvePairingRequest(code, masterKey, nowMs = Date.now()) {
    const normalized = String(code || '').trim().toUpperCase();
    const state = await this.loadState();
    const session = state.pairings[normalized];
    if (!session || !session.pendingDevice) {
      throw new Error('No pending device request for this code.');
    }
    if (nowMs - session.createdAt > PAIRING_TTL_MS) {
      delete state.pairings[normalized];
      await this.saveState(state);
      throw new Error('Pairing code expired. Generate a new one.');
    }

    const encryptedMasterKey = await sealMasterKeyForDevice(
      masterKey,
      session.pendingDevice.publicKeyB64
    );

    session.encryptedMasterKey = encryptedMasterKey;
    session.status = 'approved';

    const now = new Date().toISOString();
    const existing = state.devices.find((d) => d.id === session.pendingDevice.id);
    if (existing) {
      existing.revoked = false;
      existing.lastSeen = now;
      existing.publicKeyB64 = session.pendingDevice.publicKeyB64;
    } else {
      state.devices.push({
        ...session.pendingDevice,
        lastSeen: now,
        revoked: false,
      });
    }

    await this.saveState(state);
    return session;
  }

  async completePairing(code, publicKeyB64, privateKeyB64, nowMs = Date.now()) {
    const normalized = String(code || '').trim().toUpperCase();
    const state = await this.loadState();
    const session = state.pairings[normalized];
    if (!session) throw new Error('Pairing code not found.');
    if (nowMs - session.createdAt > PAIRING_TTL_MS) {
      delete state.pairings[normalized];
      await this.saveState(state);
      throw new Error('Pairing code expired. Generate a new one.');
    }
    if (session.status !== 'approved' || !session.encryptedMasterKey) {
      throw new Error('Waiting for approval from your logged-in device.');
    }

    const masterKey = await unsealMasterKeyForDevice(
      session.encryptedMasterKey,
      publicKeyB64,
      privateKeyB64
    );
    // One-time use: wipe sealed key from server state after successful unseal
    session.encryptedMasterKey = null;
    session.status = 'completed';
    await this.saveState(state);
    return masterKey;
  }

  async revokeDevice(deviceId) {
    const state = await this.loadState();
    const target = state.devices.find((d) => d.id === deviceId);
    if (!target) throw new Error('Device not found.');
    target.revoked = true;
    await this.saveState(state);
    return state.devices;
  }
}
