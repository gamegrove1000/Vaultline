import test from 'node:test';
import assert from 'node:assert/strict';
import { EncryptedThumbCache, MAX_THUMB_CACHE_BYTES } from '../src/thumbCache.js';
import { generateRecoveryAndMasterKey } from '../src/crypto.js';

function createMemoryThumbStorage() {
  const store = new Map();
  return {
    async getThumbCacheItem(id) {
      return store.get(id) || null;
    },
    async getAllThumbCache() {
      return Array.from(store.values());
    },
    async saveThumbCacheItem(entry) {
      store.set(entry.id, { ...entry });
    },
    async deleteThumbCacheItem(id) {
      store.delete(id);
    },
    async clearThumbCache() {
      store.clear();
    },
  };
}

test('default thumbnail cache limit is 500 MB', () => {
  assert.equal(MAX_THUMB_CACHE_BYTES, 500 * 1024 * 1024);
});

test('thumbnail cache encrypts stored bytes and decrypts back identically', async () => {
  const storage = createMemoryThumbStorage();
  const cache = new EncryptedThumbCache({ storage });
  const { masterKey } = await generateRecoveryAndMasterKey();
  const { masterKey: wrongKey } = await generateRecoveryAndMasterKey();

  const plain = new Uint8Array([0xff, 0xd8, 1, 2, 3, 4, 5, 6, 7, 8, 0xff, 0xd9]);
  await cache.set('photo-1', new Blob([plain], { type: 'image/jpeg' }), masterKey);

  // Stored entry must be encrypted (larger than plain due to nonce + auth tag, and not equal)
  const stored = await storage.getThumbCacheItem('photo-1');
  assert.ok(stored.size > plain.length);

  // Right key decrypts identically
  const restored = await cache.get('photo-1', masterKey);
  assert.equal(restored.type, 'image/jpeg');
  assert.deepEqual(new Uint8Array(await restored.arrayBuffer()), plain);

  // Wrong key cannot decrypt
  const failed = await cache.get('photo-1', wrongKey);
  assert.equal(failed, null);
});

test('thumbnail cache evicts oldest entries when limit is exceeded and clear() resets to 0', async () => {
  const storage = createMemoryThumbStorage();
  // Use a small maxBytes (200 bytes) to verify LRU eviction deterministically
  const cache = new EncryptedThumbCache({ storage, maxBytes: 200 });
  const { masterKey } = await generateRecoveryAndMasterKey();

  const sample = new Blob([new Uint8Array(50).fill(9)], { type: 'image/jpeg' });
  await cache.set('p1', sample, masterKey);
  await new Promise((r) => setTimeout(r, 5));
  await cache.set('p2', sample, masterKey);
  await new Promise((r) => setTimeout(r, 5));
  await cache.set('p3', sample, masterKey);

  // Total should be <= 200 bytes, and oldest ('p1') evicted once 3 * (50 + 40 overhead) > 200
  const total = await cache.getTotalBytes();
  assert.ok(total <= 200);
  assert.equal(await storage.getThumbCacheItem('p1'), null);
  assert.ok(await storage.getThumbCacheItem('p3'));

  await cache.clear();
  assert.equal(await cache.getTotalBytes(), 0);
});
