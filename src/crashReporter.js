/**
 * Private, scrubbed crash reporter (Part 6).
 * - Never includes photo names, file paths, keys, passwords, emails, or photo content
 * - Rate-limited per session
 * - Opt-out toggle ON by default
 */
const OPT_IN_KEY = 'vaultline_crash_reports_enabled_v1';
const MAX_REPORTS_PER_WINDOW = 5;
const WINDOW_MS = 60 * 1000;

export function isCrashReportingEnabled(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try {
    return storage?.getItem(OPT_IN_KEY) !== '0';
  } catch {
    return true;
  }
}

export function setCrashReportingEnabled(enabled, storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try {
    storage?.setItem(OPT_IN_KEY, enabled ? '1' : '0');
  } catch {
    // ignore
  }
}

export function scrubSensitiveText(input) {
  return String(input || '')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[redacted-email]')
    .replace(/(?:[A-Za-z]:\\|\/(?:storage|sdcard|Users|home|data)\/)[^\s"']+/gi, '[redacted-path]')
    .replace(/[A-Za-z0-9._-]+\.(jpg|jpeg|png|webp|heic|mp4|mov|mkv|vlt1|vlt2|vlt3|jks)/gi, '[redacted-file]')
    .replace(/\b[0-9a-f]{32,}\b/gi, '[redacted-key]')
    .replace(/(password|passphrase|secret|token|key)\s*[:=]\s*\S+/gi, '$1=[redacted]')
    .slice(0, 600);
}

export class PrivateCrashReporter {
  constructor({ appVersion = '0.1.0', storage = typeof localStorage !== 'undefined' ? localStorage : null, sendFn = null } = {}) {
    this.appVersion = appVersion;
    this.storage = storage;
    this.sendFn = sendFn;
    this.sentTimestamps = [];
    this.adminStore = [];
  }

  buildPayload({ error, screenName = 'home', androidVersion = 'unknown', phoneModel = 'unknown' }) {
    const rawMsg = error?.message || String(error || 'Unknown error');
    const rawStack = String(error?.stack || '').split('\n').slice(0, 5).join('\n');
    return {
      app_version: this.appVersion,
      android_version: String(androidVersion).slice(0, 32),
      phone_model: String(phoneModel).slice(0, 64),
      screen_name: String(screenName).slice(0, 48),
      error_text: scrubSensitiveText(rawMsg),
      short_stack: scrubSensitiveText(rawStack),
      created_at: new Date().toISOString(),
    };
  }

  async report({ error, screenName, androidVersion, phoneModel }) {
    if (!isCrashReportingEnabled(this.storage)) return { sent: false, reason: 'opted_out' };
    const now = Date.now();
    this.sentTimestamps = this.sentTimestamps.filter((t) => now - t < WINDOW_MS);
    if (this.sentTimestamps.length >= MAX_REPORTS_PER_WINDOW) {
      return { sent: false, reason: 'rate_limited' };
    }
    this.sentTimestamps.push(now);

    const payload = this.buildPayload({ error, screenName, androidVersion, phoneModel });
    this.adminStore.push(payload);
    if (this.sendFn) {
      await this.sendFn(payload);
    }
    return { sent: true, payload };
  }

  getAdminReports({ callerRole = 'user' } = {}) {
    if (callerRole !== 'admin') {
      throw new Error('Forbidden: admin role required');
    }
    return [...this.adminStore];
  }
}
