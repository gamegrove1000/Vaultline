import { showToast } from './uiFeedback.js';

export const THREE_DAYS_MS = 3 * 24 * 60 * 60 * 1000;

export const DEFAULT_NOTIFICATION_PREFS = {
  hostOffline3Days: true,
  vaultSpace80: true,
  backupFinished: true,
  integrityProblem: true,
  requestedAvailable: true,
};

export class NotificationCenter {
  constructor({ storage, isAndroidFn = null, androidPushFn = null, webNoticeFn = null } = {}) {
    this.storage = storage;
    this.isAndroidFn =
      isAndroidFn || (() => typeof window !== 'undefined' && Boolean(window.Capacitor?.isNativePlatform?.()));
    this.androidPushFn = androidPushFn;
    this.webNoticeFn = webNoticeFn || ((msg) => showToast(msg));
  }

  async getPrefs() {
    const saved = this.storage ? await this.storage.load() : null;
    return { ...DEFAULT_NOTIFICATION_PREFS, ...(saved || {}) };
  }

  async setPref(type, enabled) {
    const prefs = await this.getPrefs();
    prefs[type] = Boolean(enabled);
    if (this.storage) await this.storage.save(prefs);
    return prefs;
  }

  async notify(type, message) {
    const prefs = await this.getPrefs();
    if (!prefs[type]) return false;

    if (this.isAndroidFn() && this.androidPushFn) {
      await this.androidPushFn({ type, message });
    } else if (this.isAndroidFn() && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      new Notification('Vaultline', { body: message });
    } else {
      this.webNoticeFn(message);
    }
    return true;
  }

  async evaluateSystemAlerts({ hosts = [], usedBytes = 0, capBytes = 0, nowMs = Date.now() }) {
    const triggered = [];

    for (const host of hosts) {
      if (host.revoked || !host.lastSeen) continue;
      const age = nowMs - new Date(host.lastSeen).getTime();
      if (age > THREE_DAYS_MS) {
        const msg = `${host.name} has been offline for more than 3 days.`;
        if (await this.notify('hostOffline3Days', msg)) triggered.push({ type: 'hostOffline3Days', msg });
      }
    }

    if (capBytes > 0 && usedBytes / capBytes >= 0.8) {
      const pct = Math.round((usedBytes / capBytes) * 100);
      const msg = `Vault space is at ${pct}% of your ${Math.round(capBytes / (1024 ** 3))} GB cap.`;
      if (await this.notify('vaultSpace80', msg)) triggered.push({ type: 'vaultSpace80', msg });
    }

    return triggered;
  }
}
