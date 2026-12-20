/**
 * iOS Backup Manager:
 * Because iOS restricts background execution for WebViews/PWAs,
 * provides an explicit "Backup Now" trigger plus opportunistic upload
 * whenever the app returns to foreground or gains network.
 */
export class IosBackupController {
  constructor({ queue, onStatus = () => {} }) {
    this.queue = queue;
    this.onStatus = onStatus;
  }

  async backupNow() {
    this.onStatus('Backing up now...');
    await this.queue.start();
    const stats = this.queue.getStats();
    this.onStatus(`Backup complete: ${stats.done} uploaded, ${stats.skipped} skipped.`);
    return stats;
  }

  async runOpportunisticUpload() {
    if (typeof document !== 'undefined' && document.hidden) return false;
    if (!this.queue.hasPending()) return false;
    await this.queue.start();
    return true;
  }
}
