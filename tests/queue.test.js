import test from 'node:test';
import assert from 'node:assert/strict';
import { UploadQueue } from '../src/uploadQueue.js';

function createMemoryStorage() {
  const queue = new Map();
  const hashes = new Set();
  return {
    async getAllQueueItems() {
      return Array.from(queue.values()).sort((a, b) => a.createdAt - b.createdAt);
    },
    async saveQueueItem(item) {
      queue.set(item.id, { ...item });
    },
    async deleteQueueItem(id) {
      queue.delete(id);
    },
    async getAllHashes() {
      return Array.from(hashes);
    },
    async saveHash(sha256) {
      hashes.add(sha256);
    },
  };
}

test('upload queue processes at most 3 files at a time', async () => {
  const storage = createMemoryStorage();
  let currentActive = 0;
  let maxActive = 0;

  const queue = new UploadQueue({
    concurrency: 3,
    maxRetries: 3,
    retryDelayMs: 0,
    storage,
    processAndUpload: async () => {
      currentActive++;
      if (currentActive > maxActive) maxActive = currentActive;
      await new Promise((r) => setTimeout(r, 25));
      currentActive--;
    },
  });

  await queue.init();
  const files = Array.from({ length: 7 }, (_, i) =>
    new File([new Uint8Array([i + 1])], `photo-${i}.jpg`, { type: 'image/jpeg' })
  );
  await queue.enqueueFiles(files);
  await queue.start();

  assert.equal(maxActive, 3);
  assert.equal(queue.getStats().done, 7);
});

test('upload queue retries failed uploads up to 3 times', async () => {
  const storage = createMemoryStorage();
  const attemptCounts = new Map();

  const queue = new UploadQueue({
    concurrency: 3,
    maxRetries: 3,
    retryDelayMs: 0,
    storage,
    processAndUpload: async (item) => {
      const count = (attemptCounts.get(item.filename) || 0) + 1;
      attemptCounts.set(item.filename, count);
      if (item.filename === 'flaky.jpg' && count < 3) {
        throw new Error('Temporary network error');
      }
      if (item.filename === 'broken.jpg') {
        throw new Error('Permanent error');
      }
    },
  });

  await queue.init();
  await queue.enqueueFiles([
    new File([new Uint8Array([10])], 'flaky.jpg', { type: 'image/jpeg' }),
    new File([new Uint8Array([20])], 'broken.jpg', { type: 'image/jpeg' }),
  ]);
  await queue.start();

  assert.equal(attemptCounts.get('flaky.jpg'), 3); // 1 initial + 2 retries -> succeeded
  assert.equal(attemptCounts.get('broken.jpg'), 4); // 1 initial + 3 retries -> failed
  assert.equal(queue.getStats().done, 1);
  assert.equal(queue.getStats().failed, 1);
});

test('upload queue skips duplicates by SHA-256 hash and resumes after refresh', async () => {
  const storage = createMemoryStorage();

  // First session: upload one file and simulate a second file still mid-flight during a refresh
  const f1 = new File([new Uint8Array([1, 2, 3])], 'a.jpg', { type: 'image/jpeg' });
  const f1Duplicate = new File([new Uint8Array([1, 2, 3])], 'a-copy.jpg', { type: 'image/jpeg' });
  const f2 = new File([new Uint8Array([4, 5, 6])], 'b.jpg', { type: 'image/jpeg' });

  const q1 = new UploadQueue({
    concurrency: 3,
    maxRetries: 3,
    retryDelayMs: 0,
    storage,
    processAndUpload: async () => {},
  });
  await q1.init();
  await q1.enqueueFiles([f1]);
  await q1.start();

  // Simulate an item interrupted mid-upload before page refresh
  await storage.saveQueueItem({
    id: 'interrupted-1',
    file: f2,
    filename: 'b.jpg',
    size: f2.size,
    status: 'uploading',
    attempts: 0,
    error: null,
    sha256: null,
    createdAt: Date.now() + 100,
  });

  // Second session (after page refresh)
  const q2 = new UploadQueue({
    concurrency: 3,
    maxRetries: 3,
    retryDelayMs: 0,
    storage,
    processAndUpload: async () => {},
  });
  await q2.init();
  assert.equal(q2.hasPending(), true); // Interrupted item reset to pending

  await q2.enqueueFiles([f1Duplicate]);
  await q2.start();

  const stats = q2.getStats();
  assert.equal(stats.done, 2); // a.jpg from session 1 + b.jpg resumed in session 2
  assert.equal(stats.skipped, 1); // a-copy.jpg skipped as duplicate
});
