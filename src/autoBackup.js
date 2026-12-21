const AUTO_BACKUP_KEY = 'vaultline_autobackup_settings_v1';

export const BRAND_BATTERY_GUIDES = [
  {
    brand: 'Xiaomi / Redmi / POCO',
    steps: 'Settings → Apps → Manage apps → Vaultline → Battery saver → No restrictions, and turn on Autostart.',
  },
  {
    brand: 'Samsung',
    steps: 'Settings → Apps → Vaultline → Battery → Unrestricted (remove from Sleeping apps).',
  },
  {
    brand: 'Oppo / Realme',
    steps: 'Settings → Battery → More battery settings → Optimize battery use → Vaultline → Don’t optimize, and allow Auto-launch.',
  },
  {
    brand: 'Vivo',
    steps: 'Settings → Battery → Background power consumption management → Vaultline → Allow high background power usage.',
  },
  {
    brand: 'OnePlus',
    steps: 'Settings → Apps → Vaultline → Battery usage → Allow background activity & Allow auto-launch.',
  },
];

export function loadAutoBackupSettings(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  const defaults = {
    enabled: true,
    wifiOnly: true,
    chargingOnly: true,
    lastBackupAt: null,
    waitingCount: 0,
    pauseReason: '',
  };
  if (!storage) return defaults;
  try {
    return { ...defaults, ...JSON.parse(storage.getItem(AUTO_BACKUP_KEY) || '{}') };
  } catch {
    return defaults;
  }
}

export function saveAutoBackupSettings(settings, storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  if (!storage) return;
  storage.setItem(AUTO_BACKUP_KEY, JSON.stringify(settings));
}

export function estimateBackupMinutes(totalBytes, speedBytesPerSec = 1.5 * 1024 * 1024) {
  if (!totalBytes || totalBytes <= 0) return 'Under 1 minute';
  const mins = Math.max(1, Math.ceil(totalBytes / speedBytesPerSec / 60));
  if (mins < 60) return `About ${mins} minute${mins === 1 ? '' : 's'}`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem ? `About ${hrs}h ${rem}m` : `About ${hrs} hour${hrs === 1 ? '' : 's'}`;
}

export function formatAutoBackupStatusLine(settings) {
  if (!settings.enabled) return 'Automatic backup is off';
  if (settings.pauseReason) return `Backup paused: ${settings.pauseReason}`;
  if (settings.waitingCount > 0) return `${settings.waitingCount} ${settings.waitingCount === 1 ? 'photo' : 'photos'} waiting`;
  if (settings.lastBackupAt) {
    const mins = Math.max(0, Math.floor((Date.now() - new Date(settings.lastBackupAt).getTime()) / 60000));
    if (mins < 2) return 'Backed up just now';
    if (mins < 60) return `Backed up ${mins} minutes ago`;
    const hrs = Math.floor(mins / 60);
    return `Backed up ${hrs} hour${hrs === 1 ? '' : 's'} ago`;
  }
  return 'Ready to back up automatically';
}
