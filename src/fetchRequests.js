import { isDeviceOnline } from './deviceCrypto.js';

export const TEMP_EXPIRY_MS = 24 * 60 * 60 * 1000; // 24 hours

export function isFetchRequestExpired(req, nowMs = Date.now()) {
  if (!req || !req.expiresAt) return false;
  return nowMs > req.expiresAt;
}

/**
 * Manages fetch requests for "host only" originals:
 * - Creates a queued request if the Host is offline ("Stored on [device name], currently offline")
 * - When Host is online, Host uploads a temporary encrypted copy to R2 with 24h expiry
 */
export class FetchRequestStore {
  constructor(storage) {
    this.storage = storage;
  }

  async loadRequests() {
    return (await this.storage.load()) || [];
  }

  async saveRequests(list) {
    await this.storage.save(list);
  }

  async createFetchRequest({ itemId, hostDevice, nowMs = Date.now() }) {
    const list = await this.loadRequests();
    const existing = list.find((r) => r.itemId === itemId && r.status === 'pending');
    const online = isDeviceOnline(hostDevice, nowMs);
    const deviceName = hostDevice?.name || 'Host';

    if (existing) {
      return {
        hostOnline: online,
        message: online
          ? `Request queued — ${deviceName} is online.`
          : `Stored on ${deviceName}, currently offline`,
        request: existing,
      };
    }

    const req = {
      id: `req-${nowMs}-${Math.random().toString(36).slice(2, 7)}`,
      itemId,
      hostDeviceId: hostDevice?.id || null,
      status: 'pending',
      tempR2Key: null,
      expiresAt: null,
      createdAt: nowMs,
    };

    list.push(req);
    await this.saveRequests(list);

    return {
      hostOnline: online,
      message: online
        ? `Requesting from ${deviceName} (24h encrypted copy)...`
        : `Stored on ${deviceName}, currently offline`,
      request: req,
    };
  }

  async getPendingForHost(hostDeviceId) {
    const list = await this.loadRequests();
    return list.filter(
      (r) => r.status === 'pending' && (!hostDeviceId || r.hostDeviceId === hostDeviceId)
    );
  }

  async markReady({ requestId, tempR2Key, nowMs = Date.now() }) {
    const list = await this.loadRequests();
    const req = list.find((r) => r.id === requestId);
    if (!req) throw new Error('Fetch request not found.');
    req.status = 'ready';
    req.tempR2Key = tempR2Key;
    req.expiresAt = nowMs + TEMP_EXPIRY_MS;
    await this.saveRequests(list);
    return req;
  }
}
