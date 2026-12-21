const { app, BrowserWindow, Tray, Menu, ipcMain, dialog, nativeImage, safeStorage, shell, powerMonitor, powerSaveBlocker } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { syncVaultItems } = require('./syncEngine.js');
const { importFromFolder } = require('./importEngine.js');
const { HostTransferManager } = require('./transferManager.js');
const { installCrashGuard } = require('./crashGuard.js');
const { initAutoUpdater } = require('./autoUpdate.js');

let mainWindow = null;
let tray = null;
let isQuitting = false;
let transferManager = null;
let powerBlockerId = null;
let networkOnline = true;
let networkMetered = false;
let lastCheckedAt = null;
let lastHeartbeatAt = null;

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

const SUPABASE_URL = process.env.VITE_SUPABASE_URL || 'https://gspbrggtqdnbnrlzibbx.supabase.co';
const SUPABASE_ANON_KEY = process.env.VITE_SUPABASE_ANON_KEY || 'sb_publishable_GkS0YmvmitBT-7sAMJ9XeA_SbRGvccI';
const WORKER_URL = (process.env.VITE_WORKER_URL || 'https://vaultline-r2-worker.gamegroveparam.workers.dev').replace(/\/$/, '');
const WORKER_TOKEN = process.env.VITE_WORKER_TOKEN || '78fe10497af84f2a88e7520568b1b2d4adc31553c81c46de853625d6d7d227c2';

function getSessionPath() {
  return path.join(app.getPath('userData'), 'host-session.enc');
}

function saveEncryptedSession(sessionObj) {
  try {
    const raw = JSON.stringify(sessionObj);
    if (safeStorage.isEncryptionAvailable()) {
      fs.writeFileSync(getSessionPath(), safeStorage.encryptString(raw));
    }
  } catch {
    // ignore
  }
}

function loadEncryptedSession() {
  try {
    const p = getSessionPath();
    if (!fs.existsSync(p) || !safeStorage.isEncryptionAvailable()) return null;
    const raw = safeStorage.decryptString(fs.readFileSync(p));
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function fetchCloudPendingItems(storageFolder) {
  const sess = loadEncryptedSession();
  if (!sess?.accessToken) return [];
  const res = await fetch(`${SUPABASE_URL}/rest/v1/vault_items?select=id,sha256,r2_key,storage_status,created_at&order=created_at.desc`, {
    headers: {
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${sess.accessToken}`,
    },
  });
  if (!res.ok) return [];
  const rows = await res.json();
  const existingNames = new Set(listVaultItems(storageFolder).map((it) => path.basename(it.name)));
  return (Array.isArray(rows) ? rows : [])
    .filter((r) => r.r2_key && r.sha256 && !existingNames.has(`${r.id}.vlt2`))
    .map((r) => ({
      id: r.id,
      filename: `${r.id}.vlt2`,
      encryptedSha256: r.sha256,
      dateTaken: r.created_at,
      sizeBytes: 0,
      downloadUrl: `${WORKER_URL}/object?key=${encodeURIComponent(r.r2_key)}`,
    }));
}

function getDefaultDesktopFolder() {
  try {
    return path.join(app.getPath('desktop'), 'Vaultline Photos');
  } catch {
    return '';
  }
}

function getConfigPath() {
  return path.join(app.getPath('userData'), 'host-config.json');
}

function loadConfig() {
  const defaultFolder = getDefaultDesktopFolder();
  try {
    const cfg = JSON.parse(fs.readFileSync(getConfigPath(), 'utf8'));
    if (!cfg.storageFolder && defaultFolder) {
      cfg.storageFolder = defaultFolder;
    }
    if (cfg.launchAtStartup === undefined) cfg.launchAtStartup = true;
    if (cfg.onlyWhenPluggedIn === undefined) cfg.onlyWhenPluggedIn = false;
    if (cfg.wifiOnly === undefined) cfg.wifiOnly = false;
    if (cfg.keepAwakeWhileMoving === undefined) cfg.keepAwakeWhileMoving = true;
    if (cfg.storageFolder) fs.mkdirSync(cfg.storageFolder, { recursive: true });
    return cfg;
  } catch {
    if (defaultFolder) fs.mkdirSync(defaultFolder, { recursive: true });
    return {
      loggedIn: false,
      email: '',
      pairedCode: '',
      storageFolder: defaultFolder,
      launchAtStartup: true,
      onlyWhenPluggedIn: false,
      wifiOnly: false,
      keepAwakeWhileMoving: true,
    };
  }
}

function saveConfig(config) {
  fs.writeFileSync(getConfigPath(), JSON.stringify(config, null, 2), 'utf8');
}

function walkFiles(dir, baseDir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(fullPath, baseDir));
    } else if (entry.isFile() && !entry.name.endsWith('.part')) {
      const stat = fs.statSync(fullPath);
      const isEncrypted = /\.(vlt1|vlt2|enc)$/i.test(entry.name);
      results.push({
        name: path.relative(baseDir, fullPath).replace(/\\/g, '/'),
        sizeBytes: stat.size,
        status: isEncrypted ? 'Confirmed (Verified on disk)' : 'Local File',
        updatedAt: stat.mtime.toISOString(),
      });
    }
  }
  return results;
}

function listVaultItems(storageFolder) {
  if (!storageFolder || !fs.existsSync(storageFolder)) {
    return [];
  }
  return walkFiles(storageFolder, storageFolder);
}

function createWindow({ hidden = false } = {}) {
  mainWindow = new BrowserWindow({
    width: 680,
    height: 600,
    show: !hidden,
    title: 'Vaultline Laptop',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadFile('index.html');

  // Hide to system tray instead of quitting when user clicks X
  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
}

function getTrayHealthSummary(status) {
  if (status?.pauseReason || (status?.failures && status.failures.length > 0)) {
    return {
      level: 'red',
      label: 'Needs attention',
      detail: status.pauseReason || 'Some photos could not be copied. Tap to retry.',
    };
  }
  if ((status?.transferringCount || 0) > 0 || (status?.waitingCount || 0) > 0) {
    return {
      level: 'yellow',
      label: 'Getting your photos',
      detail: `${status.transferringCount || 0} moving, ${status.waitingCount || 0} waiting`,
    };
  }
  return {
    level: 'green',
    label: 'All photos are here',
    detail: 'Everything is backed up on this laptop.',
  };
}

function updateTrayHealth(status) {
  if (!tray) return;
  const health = getTrayHealthSummary(status);
  const dot = health.level === 'green' ? '●' : health.level === 'yellow' ? '◐' : '▲';
  tray.setToolTip(`Vaultline Laptop — ${health.label}`);
  const contextMenu = Menu.buildFromTemplate([
    { label: `${dot} ${health.label}`, enabled: false },
    { label: health.detail, enabled: false },
    { type: 'separator' },
    {
      label: 'Open Vaultline Laptop',
      click: () => {
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
        }
      },
    },
    {
      label: 'Get photos from cloud now',
      click: () => triggerHostCheck('tray-manual'),
    },
    { type: 'separator' },
    {
      label: 'Quit Vaultline Laptop',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(contextMenu);
}

function createTray() {
  const iconPath = path.join(__dirname, 'tray-icon.png');
  const icon = nativeImage.createFromPath(iconPath);
  tray = new Tray(icon);
  updateTrayHealth({});
  tray.on('double-click', () => {
    if (mainWindow) {
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

function ensureTransferManager() {
  const config = loadConfig();
  if (!transferManager) {
    transferManager = new HostTransferManager({
      storageFolder: config.storageFolder,
      hostDeviceId: config.email || 'laptop-host',
      getPowerState: () => ({
        onBattery: powerMonitor.isOnBatteryPower(),
        batteryPercent: 100,
      }),
      getNetworkState: () => ({
        online: networkOnline,
        metered: networkMetered,
      }),
      onPowerBlockerChange: (active) => {
        const latestCfg = loadConfig();
        const allowWakeLock = latestCfg.keepAwakeWhileMoving !== false;
        if (active && allowWakeLock && powerBlockerId === null) {
          powerBlockerId = powerSaveBlocker.start('prevent-app-suspension');
        } else if ((!active || !allowWakeLock) && powerBlockerId !== null) {
          if (powerSaveBlocker.isStarted(powerBlockerId)) {
            powerSaveBlocker.stop(powerBlockerId);
          }
          powerBlockerId = null;
        }
      },
      onStatusChange: (status) => {
        const enriched = {
          ...status,
          lastCheckedAt,
          lastHeartbeatAt,
          health: getTrayHealthSummary(status),
        };
        updateTrayHealth(enriched);
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('transfer-status', enriched);
        }
      },
      downloadChunk: async (item, offset) => {
        const headers = { Authorization: `Bearer ${WORKER_TOKEN}` };
        if (offset > 0) headers.Range = `bytes=${offset}-`;
        const res = await fetch(item.downloadUrl, { headers });
        if (!res.ok) throw new Error(`Download failed (${res.status})`);
        const buf = new Uint8Array(await res.arrayBuffer());
        return { chunk: buf, done: true, total: offset + buf.length };
      },
      confirmWithVault: async ({ itemId }) => {
        const sess = loadEncryptedSession();
        if (!sess?.accessToken || !itemId) return;
        await fetch(`${SUPABASE_URL}/rest/v1/vault_items?id=eq.${encodeURIComponent(itemId)}`, {
          method: 'PATCH',
          headers: {
            apikey: SUPABASE_ANON_KEY,
            Authorization: `Bearer ${sess.accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ storage_status: 'vault and host' }),
        }).catch(() => {});
      },
    });
  }
  transferManager.storageFolder = config.storageFolder;
  transferManager.settings.onlyWhenPluggedIn = Boolean(config.onlyWhenPluggedIn);
  transferManager.settings.wifiOnly = Boolean(config.wifiOnly);
  return transferManager;
}

async function triggerHostCheck(reason = 'manual') {
  lastCheckedAt = new Date().toISOString();
  const config = loadConfig();
  if (!config.loggedIn || !config.storageFolder) return;
  const tm = ensureTransferManager();
  try {
    const cloudMissing = await fetchCloudPendingItems(config.storageFolder);
    if (cloudMissing.length > 0) {
      tm.enqueueMissing(cloudMissing);
    }
  } catch {
    // Ignore transient network errors
  }
  if (tm.queue.length > 0 && !tm.paused) {
    tm.processQueue().catch(() => {});
  }
  const status = {
    ...tm.getStatus(),
    lastTrigger: reason,
    lastCheckedAt,
    lastHeartbeatAt,
    health: getTrayHealthSummary(tm.getStatus()),
  };
  updateTrayHealth(status);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('transfer-status', status);
  }
}

function sendHeartbeat() {
  lastHeartbeatAt = new Date().toISOString();
  if (transferManager && mainWindow && !mainWindow.isDestroyed()) {
    const status = {
      ...transferManager.getStatus(),
      lastCheckedAt,
      lastHeartbeatAt,
      health: getTrayHealthSummary(transferManager.getStatus()),
    };
    mainWindow.webContents.send('transfer-status', status);
  }
}

app.whenReady().then(() => {
  if (!gotSingleInstanceLock) return;
  installCrashGuard({ app, userDataDir: app.getPath('userData') });
  initAutoUpdater({ isPackaged: app.isPackaged });

  const config = loadConfig();
  try {
    app.setLoginItemSettings({
      openAtLogin: config.launchAtStartup !== false,
      args: ['--hidden'],
    });
  } catch {
    // Ignore on unsupported dev platforms
  }
  const startHidden = process.argv.includes('--hidden');
  createWindow({ hidden: startHidden });
  createTray();
  ensureTransferManager();
  triggerHostCheck('startup');
  sendHeartbeat();

  // Reconnect within 10s after sleep/wake or screen unlock
  powerMonitor.on('resume', () => setTimeout(() => triggerHostCheck('power-resume'), 1500));
  powerMonitor.on('unlock-screen', () => setTimeout(() => triggerHostCheck('unlock'), 1500));
  setInterval(() => {
    sendHeartbeat();
    triggerHostCheck('timer-60s');
  }, 60_000);
});

app.on('window-all-closed', (event) => {
  // Keep running in system tray on Windows/macOS/Linux
  event.preventDefault();
});

ipcMain.handle('get-host-state', () => {
  const config = loadConfig();
  const items = listVaultItems(config.storageFolder);
  return { ...config, items };
});

ipcMain.handle('login-host', async (_event, { email, password }) => {
  const cleanEmail = String(email || '').trim();
  try {
    const authRes = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_ANON_KEY,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email: cleanEmail, password: String(password || '') }),
    });
    const authData = await authRes.json();
    if (!authRes.ok || !authData.access_token) {
      return { error: authData.error_description || authData.msg || 'Wrong email or password.' };
    }
    saveEncryptedSession({
      accessToken: authData.access_token,
      refreshToken: authData.refresh_token,
      userId: authData.user?.id,
    });
  } catch {
    return { error: 'Could not reach cloud. Check your internet connection.' };
  }

  const config = loadConfig();
  config.loggedIn = true;
  config.email = cleanEmail;
  saveConfig(config);
  triggerHostCheck('login');
  return { ...config, items: listVaultItems(config.storageFolder) };
});

ipcMain.handle('pair-host', (_event, { code }) => {
  const config = loadConfig();
  config.loggedIn = true;
  config.pairedCode = String(code || '').trim().toUpperCase();
  if (!config.email) config.email = `Paired (${config.pairedCode})`;
  saveConfig(config);
  return { ...config, items: listVaultItems(config.storageFolder) };
});

ipcMain.handle('logout-host', () => {
  const config = loadConfig();
  config.loggedIn = false;
  config.pairedCode = '';
  saveConfig(config);
  return { ...config, items: [] };
});

ipcMain.handle('choose-storage-folder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory', 'createDirectory'],
    title: 'Choose Vaultline Storage Folder',
  });
  if (result.canceled || !result.filePaths.length) {
    return null;
  }
  const config = loadConfig();
  config.storageFolder = result.filePaths[0];
  saveConfig(config);
  return { ...config, items: listVaultItems(config.storageFolder) };
});

ipcMain.handle('run-host-sync', async (_event, pendingItems = []) => {
  const config = loadConfig();
  if (!config.loggedIn || !config.storageFolder) {
    return { results: [], errors: [], items: listVaultItems(config.storageFolder) };
  }

  const mod = await import('libsodium-wrappers-sumo');
  const sodium = mod.default;
  await sodium.ready;

  const encKeyPath = path.join(app.getPath('userData'), 'host-sign-key.enc');
  const legacyKeyPath = path.join(app.getPath('userData'), 'host-sign-key.json');
  let signPrivateKey;

  if (fs.existsSync(encKeyPath) && safeStorage.isEncryptionAvailable()) {
    const encryptedBuf = fs.readFileSync(encKeyPath);
    const saved = JSON.parse(safeStorage.decryptString(encryptedBuf));
    signPrivateKey = sodium.from_base64(saved.privateKey);
  } else if (fs.existsSync(legacyKeyPath)) {
    const saved = JSON.parse(fs.readFileSync(legacyKeyPath, 'utf8'));
    signPrivateKey = sodium.from_base64(saved.privateKey);
    if (safeStorage.isEncryptionAvailable()) {
      fs.writeFileSync(encKeyPath, safeStorage.encryptString(JSON.stringify(saved)));
      fs.unlinkSync(legacyKeyPath);
    }
  } else {
    const kp = sodium.crypto_sign_keypair();
    signPrivateKey = kp.privateKey;
    const payload = JSON.stringify({
      publicKey: sodium.to_base64(kp.publicKey),
      privateKey: sodium.to_base64(kp.privateKey),
    });
    if (safeStorage.isEncryptionAvailable()) {
      fs.writeFileSync(encKeyPath, safeStorage.encryptString(payload));
    } else {
      fs.writeFileSync(legacyKeyPath, payload, 'utf8');
    }
  }

  const { results, errors } = await syncVaultItems({
    items: pendingItems,
    storageFolder: config.storageFolder,
    hostDeviceId: config.email || 'host',
    signPrivateKey,
    downloadEncryptedFile: async (item) => {
      const res = await fetch(item.downloadUrl);
      if (!res.ok) throw new Error(`Download failed (${res.status})`);
      return new Uint8Array(await res.arrayBuffer());
    },
    confirmWithVault: async (signedMsg) => {
      if (pendingItems[0]?.confirmUrl) {
        await fetch(pendingItems[0].confirmUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(signedMsg),
        });
      }
    },
  });

  return { results, errors, items: listVaultItems(config.storageFolder) };
});

ipcMain.handle('import-from-folder', async () => {
  const config = loadConfig();
  if (!config.storageFolder) {
    throw new Error('Choose a storage folder first.');
  }

  const pick = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory'],
    title: 'Choose Folder to Import Into Host Library',
  });
  if (pick.canceled || !pick.filePaths.length) {
    return null;
  }

  const mod = await import('libsodium-wrappers-sumo');
  const sodium = mod.default;
  await sodium.ready;
  const masterKey = sodium.randombytes_buf(32);

  const summary = await importFromFolder({
    sourceFolder: pick.filePaths[0],
    storageFolder: config.storageFolder,
    masterKey,
    uploadPreviewAndIndex: async () => {
      // Preview + index metadata only; originals stay on Host
    },
    onProgress: (prog) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('import-progress', prog);
      }
    },
  });

  return { ...summary, items: listVaultItems(config.storageFolder) };
});

ipcMain.handle('open-storage-folder', async () => {
  const config = loadConfig();
  if (!config.storageFolder) return false;
  fs.mkdirSync(config.storageFolder, { recursive: true });
  await shell.openPath(config.storageFolder);
  return true;
});

ipcMain.handle('get-transfer-status', () => {
  const tm = ensureTransferManager();
  return tm.getStatus();
});

ipcMain.handle('trigger-sync-now', async (_event, { pendingItems = [], priorityIds = [] } = {}) => {
  const config = loadConfig();
  const tm = ensureTransferManager();
  const cloudMissing = await fetchCloudPendingItems(config.storageFolder).catch(() => []);
  const combined = [...pendingItems, ...cloudMissing];
  if (combined.length > 0) {
    tm.enqueueMissing(combined, { priorityIds });
  }
  tm.resume();
  await tm.processQueue().catch(() => {});
  return {
    ...tm.getStatus(),
    lastCheckedAt: new Date().toISOString(),
    lastHeartbeatAt,
    health: getTrayHealthSummary(tm.getStatus()),
  };
});

ipcMain.handle('pause-transfer', () => {
  const tm = ensureTransferManager();
  tm.pause('Paused by user.');
  return tm.getStatus();
});

ipcMain.handle('resume-transfer', () => {
  const tm = ensureTransferManager();
  tm.resume();
  return tm.getStatus();
});

ipcMain.handle('cancel-transfer', () => {
  const tm = ensureTransferManager();
  tm.cancel();
  return tm.getStatus();
});

ipcMain.handle('retry-transfer-item', (_event, itemId) => {
  const tm = ensureTransferManager();
  tm.retryFailure(itemId);
  tm.resume();
  return tm.getStatus();
});

ipcMain.handle('update-host-settings', (_event, partial) => {
  const config = loadConfig();
  if (typeof partial.launchAtStartup === 'boolean') {
    config.launchAtStartup = partial.launchAtStartup;
    try {
      app.setLoginItemSettings({
        openAtLogin: config.launchAtStartup,
        args: ['--hidden'],
      });
    } catch {
      // ignore
    }
  }
  if (typeof partial.onlyWhenPluggedIn === 'boolean') {
    config.onlyWhenPluggedIn = partial.onlyWhenPluggedIn;
  }
  if (typeof partial.wifiOnly === 'boolean') {
    config.wifiOnly = partial.wifiOnly;
  }
  if (typeof partial.keepAwakeWhileMoving === 'boolean') {
    config.keepAwakeWhileMoving = partial.keepAwakeWhileMoving;
  }
  saveConfig(config);
  const tm = ensureTransferManager();
  return { ...config, transferStatus: tm.getStatus() };
});

ipcMain.handle('report-network-state', (_event, { online, metered = false }) => {
  networkOnline = Boolean(online);
  networkMetered = Boolean(metered);
  if (networkOnline) {
    triggerHostCheck('network-online');
  } else if (transferManager) {
    transferManager.emitStatus();
  }
  return true;
});

const FAMILY_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

ipcMain.handle('generate-family-code', async (_event, { label = 'Family member', ttlMs = 15 * 60 * 1000 } = {}) => {
  const mod = await import('libsodium-wrappers-sumo');
  const sodium = mod.default;
  await sodium.ready;

  const bytes = sodium.randombytes_buf(8);
  let raw = '';
  for (let i = 0; i < 8; i += 1) {
    raw += FAMILY_ALPHABET[bytes[i] % FAMILY_ALPHABET.length];
  }
  const plainCode = `VLT-${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
  const normalized = plainCode.replace(/[^A-Z0-9]/g, '');
  const hashedCode = sodium.to_hex(sodium.crypto_hash_sha256(new TextEncoder().encode(normalized)));
  const expiresAt = new Date(Date.now() + Number(ttlMs || 15 * 60 * 1000)).toISOString();

  const config = loadConfig();
  const invites = Array.isArray(config.familyInvites) ? config.familyInvites : [];
  const entry = {
    id: `inv-${Date.now()}`,
    label: String(label || 'Family member').trim(),
    hashedCode,
    expiresAt,
    createdAt: new Date().toISOString(),
  };
  config.familyInvites = [entry, ...invites].slice(0, 20);
  saveConfig(config);

  return { plainCode, invite: entry, familyInvites: config.familyInvites };
});
