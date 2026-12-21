import { encryptWithKey, decryptWithKey } from './crypto.js';

export const MAX_THUMB_CACHE_BYTES = 500 * 1024 * 1024; // 500 MB

/**
 * Encrypted thumbnail cache backed by IndexedDB (or an in-memory store in tests).
 * Enforces a 500 MB LRU size limit and encrypts every cached thumbnail with the master/cache key.
 */
export class EncryptedThumbCache {
  constructor({ storage = null, maxBytes = MAX_THUMB_CACHE_BYTES } = {}) {
    this.storage = storage;
    this.maxBytes = maxBytes;
  }

  async getTotalBytes() {
    if (!this.storage) return 0;
    const items = await this.storage.getAllThumbCache();
    return items.reduce((sum, item) => sum + (item.size || 0), 0);
  }

  async get(id, key) {
    if (!this.storage) return null;
    const entry = await this.storage.getThumbCacheItem(id);
    if (!entry || !entry.encryptedBlob) return null;

    try {
      const encBytes = new Uint8Array(await entry.encryptedBlob.arrayBuffer());
      const plainBytes = await decryptWithKey(encBytes, key);
      entry.lastAccessed = Date.now();
      await this.storage.saveThumbCacheItem(entry);
      return new Blob([plainBytes], { type: entry.mimeType || 'image/jpeg' });
    } catch {
      return null;
    }
  }

  async set(id, blob, key) {
    if (!blob || !key) return;
    const plainBytes = new Uint8Array(await blob.arrayBuffer());
    const encBytes = await encryptWithKey(plainBytes, key);
    const encryptedBlob = new Blob([encBytes], { type: 'application/octet-stream' });
    const newSize = encryptedBlob.size;

    if (newSize > this.maxBytes) return;

    let items = await this.storage.getAllThumbCache();
    // Remove existing entry for same id if replacing
    const existing = items.find((i) => i.id === id);
    if (existing) {
      await this.storage.deleteThumbCacheItem(id);
      items = items.filter((i) => i.id !== id);
    }

    // Evict oldest-accessed items until total + newSize <= maxBytes
    items.sort((a, b) => (a.lastAccessed || 0) - (b.lastAccessed || 0));
    let total = items.reduce((sum, item) => sum + (item.size || 0), 0);

    while (total + newSize > this.maxBytes && items.length > 0) {
      const oldest = items.shift();
      await this.storage.deleteThumbCacheItem(oldest.id);
      total -= oldest.size || 0;
    }

    await this.storage.saveThumbCacheItem({
      id,
      mimeType: blob.type || 'image/jpeg',
      encryptedBlob,
      size: newSize,
      lastAccessed: Date.now(),
    });
  }

  async clear() {
    await this.storage.clearThumbCache();
  }
}
