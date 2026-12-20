import sodium from 'libsodium-wrappers-sumo';

const HASH_CHUNK_SIZE = 4 * 1024 * 1024; // 4 MB slices

/**
 * Compute the SHA-256 hex digest of a File/Blob incrementally in 4 MB slices
 * so large files (e.g. 2 GB videos) never load all into memory.
 */
export async function hashFileSha256(file) {
  await sodium.ready;
  const state = sodium.crypto_hash_sha256_init();
  for (let offset = 0; offset < file.size; offset += HASH_CHUNK_SIZE) {
    const end = Math.min(offset + HASH_CHUNK_SIZE, file.size);
    const sliceBytes = new Uint8Array(await file.slice(offset, end).arrayBuffer());
    sodium.crypto_hash_sha256_update(state, sliceBytes);
  }
  const digest = sodium.crypto_hash_sha256_final(state);
  return sodium.to_hex(digest);
}

/**
 * Concurrent upload queue:
 * - Processes at most `concurrency` (default 3) files at a time
 * - Retries failed uploads up to `maxRetries` (default 3) times
 * - Skips duplicates by comparing original file SHA-256 hash
 * - Persists state via `storage` so unfinished items resume after a page refresh
 */
export class UploadQueue {
  constructor({
    concurrency = 3,
    maxRetries = 3,
    retryDelayMs = 500,
    storage,
    processAndUpload,
    onUpdate = () => {},
  }) {
    this.concurrency = concurrency;
    this.maxRetries = maxRetries;
    this.retryDelayMs = retryDelayMs;
    this.storage = storage;
    this.processAndUpload = processAndUpload;
    this.onUpdate = onUpdate;

    this.items = [];
    this.knownHashes = new Set();
    this.running = false;
    this.activeCount = 0;
  }

  async init() {
    const [savedItems, savedHashes] = await Promise.all([
      this.storage.getAllQueueItems(),
      this.storage.getAllHashes(),
    ]);

    this.knownHashes = new Set(savedHashes);
    // Any item that was mid-flight before a page refresh resets to pending so it can resume
    this.items = savedItems.map((item) => {
      if (['hashing', 'encrypting', 'uploading', 'retrying'].includes(item.status)) {
        return { ...item, status: 'pending' };
      }
      return item;
    });

    for (const item of this.items) {
      if (item.status === 'pending') {
        await this.storage.saveQueueItem(item);
      }
    }

    this.emit();
    return this.items;
  }

  hasPending() {
    return this.items.some((item) => item.status === 'pending');
  }

  getStats() {
    const total = this.items.length;
    let done = 0;
    let skipped = 0;
    let failed = 0;
    let active = 0;

    for (const item of this.items) {
      if (item.status === 'done') done++;
      else if (item.status === 'skipped') skipped++;
      else if (item.status === 'failed') failed++;
      else if (item.status !== 'pending') active++;
    }

    const finished = done + skipped + failed;
    return { total, done, skipped, failed, active, finished };
  }

  emit() {
    this.onUpdate({
      items: this.items,
      stats: this.getStats(),
      running: this.running,
    });
  }

  async enqueueFiles(files) {
    const newItems = [];
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const item = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}-${i}`,
        file,
        filename: file.name || `photo-${i + 1}`,
        size: file.size || 0,
        status: 'pending',
        attempts: 0,
        error: null,
        sha256: null,
        createdAt: Date.now() + i,
      };
      this.items.push(item);
      newItems.push(item);
      await this.storage.saveQueueItem(item);
    }
    this.emit();
    return newItems;
  }

  async clearFinished() {
    const remaining = [];
    for (const item of this.items) {
      if (item.status === 'done' || item.status === 'skipped') {
        await this.storage.deleteQueueItem(item.id);
      } else {
        remaining.push(item);
      }
    }
    this.items = remaining;
    this.emit();
  }

  async start() {
    if (this.running) return;
    if (!this.hasPending()) return;

    this.running = true;
    this.emit();

    await new Promise((resolve) => {
      const pump = () => {
        while (this.activeCount < this.concurrency) {
          const next = this.items.find((item) => item.status === 'pending');
          if (!next) break;

          this.activeCount++;
          this.runItem(next).finally(() => {
            this.activeCount--;
            pump();
          });
        }

        if (this.activeCount === 0 && !this.hasPending()) {
          this.running = false;
          this.emit();
          resolve();
        }
      };

      pump();
    });
  }

  async updateItem(item, patch) {
    Object.assign(item, patch);
    await this.storage.saveQueueItem(item);
    this.emit();
  }

  async runItem(item) {
    try {
      await this.updateItem(item, { status: 'hashing', error: null });
      const sha256 = item.sha256 || (await hashFileSha256(item.file));

      if (this.knownHashes.has(sha256)) {
        await this.updateItem(item, {
          sha256,
          status: 'skipped',
          error: 'Duplicate file (already uploaded)',
          file: null, // Release file reference from memory
        });
        return;
      }

      await this.updateItem(item, { sha256 });

      let lastError = null;
      for (let attempt = 1; attempt <= this.maxRetries + 1; attempt++) {
        try {
          if (attempt > 1) {
            await this.updateItem(item, {
              status: 'retrying',
              attempts: attempt - 1,
              error: `Retrying (${attempt - 1}/${this.maxRetries})...`,
            });
            if (this.retryDelayMs > 0) {
              await new Promise((r) => setTimeout(r, this.retryDelayMs));
            }
          }

          await this.processAndUpload(item, async (stage) => {
            await this.updateItem(item, { status: stage });
          });

          this.knownHashes.add(sha256);
          await this.storage.saveHash(sha256);
          await this.updateItem(item, {
            status: 'done',
            error: null,
            file: null, // Release file reference once uploaded
          });
          return;
        } catch (err) {
          lastError = err;
          item.attempts = attempt;
        }
      }

      await this.updateItem(item, {
        status: 'failed',
        error: lastError?.message || 'Upload failed after 3 retries.',
      });
    } catch (err) {
      await this.updateItem(item, {
        status: 'failed',
        error: err?.message || 'Unexpected error.',
      });
    }
  }
}
