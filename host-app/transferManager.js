const fs = require('node:fs');
const path = require('node:path');

function sanitizeFilename(name) {
  return String(name || 'item').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
}

function getYearMonthSubdir(dateTaken) {
  if (!dateTaken) return { year: 'unknown', month: 'unknown' };
  const d = new Date(dateTaken);
  if (Number.isNaN(d.getTime())) return { year: 'unknown', month: 'unknown' };
  return {
    year: String(d.getFullYear()),
    month: String(d.getMonth() + 1).padStart(2, '0'),
  };
}

async function getSodium() {
  const mod = await import('libsodium-wrappers-sumo');
  const sodium = mod.default;
  await sodium.ready;
  return sodium;
}

async function hashFileSha256(filePath) {
  const sodium = await getSodium();
  const state = sodium.crypto_hash_sha256_init();
  const stream = fs.createReadStream(filePath, { highWaterMark: 4 * 1024 * 1024 });
  for await (const chunk of stream) {
    sodium.crypto_hash_sha256_update(state, new Uint8Array(chunk));
  }
  return sodium.to_hex(sodium.crypto_hash_sha256_final(state));
}

function checkDiskSpaceEnough(targetDir, minFreeRatio = 0.05) {
  try {
    fs.mkdirSync(targetDir, { recursive: true });
    if (typeof fs.statfsSync === 'function') {
      const stat = fs.statfsSync(targetDir);
      const total = Number(stat.blocks) * Number(stat.bsize);
      const free = Number(stat.bavail) * Number(stat.bsize);
      if (total > 0) {
        const freeRatio = free / total;
        return {
          ok: freeRatio >= minFreeRatio,
          freeRatio,
          freeBytes: free,
          totalBytes: total,
        };
      }
    }
  } catch {
    // Fall through if statfsSync is unavailable
  }
  return { ok: true, freeRatio: 1, freeBytes: 0, totalBytes: 0 };
}

/**
 * Verify a signed command from a paired device before accepting it on the Host.
 */
async function verifySignedTransferCommand(signedEnvelope, trustedDevices = []) {
  if (!signedEnvelope || !signedEnvelope.payload || !signedEnvelope.signature || !signedEnvelope.deviceId) {
    return { valid: false, reason: 'Missing device signature or device ID.' };
  }
  const device = trustedDevices.find((d) => d.id === signedEnvelope.deviceId && !d.revoked);
  if (!device || !device.publicKeyB64) {
    return { valid: false, reason: 'Untrusted or revoked device.' };
  }
  try {
    const sodium = await getSodium();
    const ok = sodium.crypto_sign_verify_detached(
      sodium.from_base64(signedEnvelope.signature),
      new TextEncoder().encode(signedEnvelope.payload),
      sodium.from_base64(device.publicKeyB64)
    );
    if (!ok) {
      return { valid: false, reason: 'Invalid device signature.' };
    }
    return { valid: true, command: JSON.parse(signedEnvelope.payload) };
  } catch (err) {
    return { valid: false, reason: err.message || 'Signature verification failed.' };
  }
}

class HostTransferManager {
  constructor({
    storageFolder,
    hostDeviceId = 'laptop-host',
    signPrivateKey = null,
    downloadChunk,
    confirmWithVault = async () => {},
    getDiskSpace = (dir) => checkDiskSpaceEnough(dir, 0.05),
    getPowerState = () => ({ onBattery: false, batteryPercent: 100 }),
    getNetworkState = () => ({ online: true, metered: false }),
    onPowerBlockerChange = () => {},
    onStatusChange = () => {},
    concurrency = 3,
    maxRetries = 5,
    retryBaseDelayMs = 500,
  }) {
    this.storageFolder = storageFolder;
    this.hostDeviceId = hostDeviceId;
    this.signPrivateKey = signPrivateKey;
    this.downloadChunk = downloadChunk;
    this.confirmWithVault = confirmWithVault;
    this.getDiskSpace = getDiskSpace;
    this.getPowerState = getPowerState;
    this.getNetworkState = getNetworkState;
    this.onPowerBlockerChange = onPowerBlockerChange;
    this.onStatusChange = onStatusChange;
    this.concurrency = concurrency;
    this.maxRetries = maxRetries;
    this.retryBaseDelayMs = retryBaseDelayMs;

    this.settings = {
      onlyWhenPluggedIn: false,
      wifiOnly: false,
    };

    this.queue = [];
    this.queuedIds = new Set();
    this.activeItems = new Map();
    this.failures = new Map();
    this.history = [];
    this.doneTodayCount = 0;
    this.doneTodayDate = new Date().toISOString().slice(0, 10);

    this.paused = false;
    this.pauseReason = '';
    this.cancelled = false;
    this.isRunning = false;
    this.bytesTransferredWindow = 0;
    this.speedBps = 0;
    this.currentFile = null;
  }

  getTargetPath(item) {
    const { year, month } = getYearMonthSubdir(item.dateTaken);
    const dir = path.join(this.storageFolder, year, month);
    const safeName = sanitizeFilename(item.filename);
    const ext = item.readable ? '' : '.vlt2';
    return path.join(dir, `${item.id}_${safeName}${ext}`);
  }

  hasVerifiedFileOnDisk(item) {
    const targetPath = this.getTargetPath(item);
    return fs.existsSync(targetPath);
  }

  /**
   * Compare vault index with library and enqueue missing items.
   * Priority items ("Transfer now") go to the front; others sort newest-first.
   * Duplicate item IDs already in queue or active are ignored.
   */
  enqueueMissing(vaultItems, { priorityIds = [] } = {}) {
    const prioritySet = new Set(priorityIds);
    const missing = vaultItems.filter((item) => !this.hasVerifiedFileOnDisk(item));

    const priorityItems = [];
    const regularItems = [];

    for (const item of missing) {
      if (this.queuedIds.has(item.id) || this.activeItems.has(item.id)) {
        if (prioritySet.has(item.id)) {
          // Promote existing queued item to front
          const idx = this.queue.findIndex((q) => q.id === item.id);
          if (idx > 0) {
            const [promoted] = this.queue.splice(idx, 1);
            this.queue.unshift(promoted);
          }
        }
        continue;
      }
      if (prioritySet.has(item.id)) {
        priorityItems.push(item);
      } else {
        regularItems.push(item);
      }
    }

    regularItems.sort((a, b) => new Date(b.dateTaken || 0).getTime() - new Date(a.dateTaken || 0).getTime());

    // Priority items go to the very front
    for (let i = priorityItems.length - 1; i >= 0; i--) {
      this.queue.unshift(priorityItems[i]);
      this.queuedIds.add(priorityItems[i].id);
    }
    for (const item of regularItems) {
      this.queue.push(item);
      this.queuedIds.add(item.id);
    }

    this.emitStatus();
    return { added: priorityItems.length + regularItems.length, queueLength: this.queue.length };
  }

  canTransferNow() {
    const net = this.getNetworkState();
    if (!net.online) return { ok: false, reason: 'Offline. Waiting for internet connection.' };
    if (this.settings.wifiOnly && net.metered) {
      return { ok: false, reason: 'Paused on metered or hotspot connection (Wi-Fi only is on).' };
    }

    const power = this.getPowerState();
    if (power.onBattery && Number(power.batteryPercent) < 15) {
      return { ok: false, reason: 'Paused because battery is below 15%. Plug in to continue.' };
    }
    if (this.settings.onlyWhenPluggedIn && power.onBattery) {
      return { ok: false, reason: 'Paused because "Only transfer when plugged in" is enabled.' };
    }

    const disk = this.getDiskSpace(this.storageFolder);
    if (!disk.ok) {
      return { ok: false, reason: 'Paused because drive free space is under 5%. Free up disk space to continue.' };
    }

    return { ok: true, reason: '' };
  }

  pause(reason = 'Paused by user.') {
    this.paused = true;
    this.pauseReason = reason;
    this.onPowerBlockerChange(false);
    this.emitStatus();
  }

  resume() {
    this.paused = false;
    this.pauseReason = '';
    this.cancelled = false;
    this.emitStatus();
    return this.processQueue();
  }

  cancel() {
    this.cancelled = true;
    this.paused = false;
    this.pauseReason = '';
    // Discard incomplete .part files for queued/active items; keep already-verified files
    for (const item of [...this.queue, ...this.activeItems.values()]) {
      const partPath = `${this.getTargetPath(item)}.part`;
      if (fs.existsSync(partPath)) {
        try {
          fs.unlinkSync(partPath);
        } catch {
          // ignore cleanup error
        }
      }
    }
    this.queue = [];
    this.queuedIds.clear();
    this.activeItems.clear();
    this.currentFile = null;
    this.onPowerBlockerChange(false);
    this.emitStatus();
  }

  async transferSingleItem(item) {
    const targetPath = this.getTargetPath(item);
    const partPath = `${targetPath}.part`;
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });

    let lastErr = null;
    for (let attempt = 1; attempt <= this.maxRetries; attempt++) {
      if (this.paused || this.cancelled) return;
      const guard = this.canTransferNow();
      if (!guard.ok) {
        this.paused = true;
        this.pauseReason = guard.reason;
        return;
      }

      try {
        let offset = fs.existsSync(partPath) ? fs.statSync(partPath).size : 0;
        const totalSize = Number(item.sizeBytes || 0);

        while (true) {
          if (this.paused || this.cancelled) return;
          const stepGuard = this.canTransferNow();
          if (!stepGuard.ok) {
            this.paused = true;
            this.pauseReason = stepGuard.reason;
            return;
          }

          const startTime = Date.now();
          const { chunk, done, total } = await this.downloadChunk(item, offset);
          const expectedTotal = Number(total || totalSize || 0);

          if (chunk && chunk.length > 0) {
            fs.appendFileSync(partPath, Buffer.from(chunk));
            offset += chunk.length;
            const elapsedSec = Math.max(0.05, (Date.now() - startTime) / 1000);
            this.speedBps = Math.round(chunk.length / elapsedSec);
            this.currentFile = {
              id: item.id,
              filename: item.filename,
              downloadedBytes: offset,
              totalBytes: expectedTotal || offset,
            };
            this.emitStatus();
          }

          if (done || (expectedTotal > 0 && offset >= expectedTotal)) {
            break;
          }
        }

        // Verify SHA-256 on disk before moving from .part
        const actualHash = await hashFileSha256(partPath);
        if (!item.encryptedSha256 || actualHash !== item.encryptedSha256) {
          // Corrupt file: remove corrupt .part so retry starts clean
          if (fs.existsSync(partPath)) fs.unlinkSync(partPath);
          throw new Error('Downloaded file did not match safety check (hash mismatch).');
        }

        fs.renameSync(partPath, targetPath);
        const diskHash = await hashFileSha256(targetPath);
        if (diskHash !== item.encryptedSha256) {
          fs.unlinkSync(targetPath);
          throw new Error('Saved file failed final disk verification.');
        }

        // Sign confirmation if private key provided
        let signed = { payload: JSON.stringify({ action: 'confirmed', itemId: item.id, encryptedSha256: item.encryptedSha256, hostDeviceId: this.hostDeviceId }), signature: '' };
        if (this.signPrivateKey) {
          const sodium = await getSodium();
          const sig = sodium.crypto_sign_detached(new TextEncoder().encode(signed.payload), this.signPrivateKey);
          signed.signature = sodium.to_base64(sig);
        }
        await this.confirmWithVault(signed, item);

        const today = new Date().toISOString().slice(0, 10);
        if (today !== this.doneTodayDate) {
          this.doneTodayDate = today;
          this.doneTodayCount = 0;
        }
        this.doneTodayCount += 1;
        this.failures.delete(item.id);
        this.recordHistory({
          id: item.id,
          filename: item.filename,
          sizeBytes: fs.statSync(targetPath).size,
          status: 'Completed',
          at: new Date().toISOString(),
        });
        return;
      } catch (err) {
        lastErr = err;
        if (attempt < this.maxRetries && !this.paused && !this.cancelled) {
          const delay = this.retryBaseDelayMs * Math.pow(2, attempt - 1);
          await new Promise((r) => setTimeout(r, delay));
        }
      }
    }

    this.failures.set(item.id, {
      id: item.id,
      filename: item.filename,
      reason: lastErr?.message || 'Transfer failed.',
      item,
    });
    this.recordHistory({
      id: item.id,
      filename: item.filename,
      sizeBytes: item.sizeBytes || 0,
      status: 'Failed',
      reason: lastErr?.message || 'Transfer failed.',
      at: new Date().toISOString(),
    });
  }

  recordHistory(entry) {
    this.history.unshift(entry);
    if (this.history.length > 50) this.history.length = 50;
  }

  async processQueue() {
    if (this.isRunning || this.paused || this.cancelled) return this.getStatus();
    const guard = this.canTransferNow();
    if (!guard.ok) {
      this.pauseReason = guard.reason;
      this.emitStatus();
      return this.getStatus();
    }

    this.pauseReason = '';
    this.isRunning = true;
    if (this.queue.length > 0) this.onPowerBlockerChange(true);
    this.emitStatus();

    const worker = async () => {
      while (!this.paused && !this.cancelled && this.queue.length > 0) {
        const item = this.queue.shift();
        this.queuedIds.delete(item.id);
        this.activeItems.set(item.id, item);
        this.emitStatus();
        try {
          await this.transferSingleItem(item);
        } finally {
          this.activeItems.delete(item.id);
          if (this.paused && !this.cancelled) {
            // Re-queue paused item at front so it resumes cleanly
            this.queue.unshift(item);
            this.queuedIds.add(item.id);
          }
          this.emitStatus();
        }
      }
    };

    try {
      const workers = Array.from({ length: Math.min(this.concurrency, Math.max(1, this.queue.length)) }, () => worker());
      await Promise.all(workers);
    } finally {
      this.isRunning = false;
      this.currentFile = null;
      this.onPowerBlockerChange(false);
      this.emitStatus();
    }
    return this.getStatus();
  }

  retryFailure(itemId) {
    const fail = this.failures.get(itemId);
    if (!fail) return false;
    this.failures.delete(itemId);
    this.enqueueMissing([fail.item], { priorityIds: [itemId] });
    return true;
  }

  getStatus() {
    const waitingBytes = this.queue.reduce((s, i) => s + Number(i.sizeBytes || 0), 0);
    const activeBytes = [...this.activeItems.values()].reduce((s, i) => s + Number(i.sizeBytes || 0), 0);
    const remainingBytes = waitingBytes + activeBytes;
    const etaSeconds = this.speedBps > 0 ? Math.ceil(remainingBytes / this.speedBps) : 0;
    const power = this.getPowerState();

    return {
      isRunning: this.isRunning,
      paused: this.paused,
      pauseReason: this.pauseReason,
      waitingCount: this.queue.length,
      transferringCount: this.activeItems.size,
      doneTodayCount: this.doneTodayCount,
      currentFile: this.currentFile,
      speedBps: this.speedBps,
      etaSeconds,
      remainingBytes,
      waitingVaultBytes: waitingBytes,
      powerState: power,
      failures: [...this.failures.values()].map(({ id, filename, reason }) => ({ id, filename, reason })),
      history: [...this.history],
    };
  }

  emitStatus() {
    this.onStatusChange(this.getStatus());
  }
}

module.exports = {
  HostTransferManager,
  verifySignedTransferCommand,
  checkDiskSpaceEnough,
  hashFileSha256,
  getYearMonthSubdir,
  sanitizeFilename,
};
