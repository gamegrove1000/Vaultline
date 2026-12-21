import { showToast } from './uiFeedback.js';

export const THREE_DAYS_MS = 3 * 24 * 60 * 60 * 1000;

export const DEFAULT_NOTIFICATION_PREFS = {
  hostOffline3Days: true,
  vaultSpace80: true,
  backupFinished: true,
  integrityProblem: true,
  requestedAvailable: true,
  familyEvents: true,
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

  async notifyFamilyOwner(eventType, details = {}) {
    const messages = {
      joinRequest: `${details.memberName || 'Someone'} wants to join your family laptop.`,
      memberInactive7Days: `${details.memberName || 'A family member'} hasn't backed up in 7 days.`,
      laptopAlmostFull: 'Your family laptop is almost full.',
      laptopOffline3Days: 'Your family laptop has been off for 3 days.',
    };
    const msg = messages[eventType];
    if (!msg) return false;
    return this.notify('familyEvents', msg);
  }

  async notifyFamilyMember(eventType, details = {}) {
    const messages = {
      approved: `${details.ownerName || 'The owner'} approved you. Your photos are moving to the family laptop.`,
      laptopOffline3Days: 'The family laptop has been off for 3 days.',
      familyStorageFull: `The family laptop is full. Ask ${details.ownerName || 'the owner'} to make more room.`,
      removed: 'You were removed from the family laptop. Your locked photos stay for 30 days so you can download them.',
    };
    const msg = messages[eventType];
    if (!msg) return false;
    return this.notify('familyEvents', msg);
  }
}
