const { app, BrowserWindow, Tray, Menu, ipcMain, dialog, nativeImage, safeStorage, shell, powerMonitor, powerSaveBlocker } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { syncVaultItems } = require('./syncEngine.js');
const { importFromFolder } = require('./importEngine.js');
const { HostTransferManager } = require('./transferManager.js');
const { installCrashGuard } = require('./crashGuard.js');
const { initAutoUpdater } = require('./autoUpdate.js');
const { loadLegacyConstants, migrateLegacyHostData, NEW_DEFAULT_PHOTOS_DIR_NAME } = require('./migration.js');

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

function parseDotEnvFile(filePath) {
  const out = {};
  try {
    if (!fs.existsSync(filePath)) return out;
    const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      let val = line.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      out[key] = val;
    }
  } catch {
    // ignore
  }
  return out;
}

function loadLocalEnvDefaults() {
  const merged = {};
  for (const filePath of [path.join(__dirname, '.env'), path.resolve(__dirname, '../.env')]) {
    Object.assign(merged, parseDotEnvFile(filePath));
  }
  return merged;
}

function getRuntimeConfig(cfg = null) {
  const localEnv = loadLocalEnvDefaults();
  const activeCfg = cfg || (() => {
    try {
      return JSON.parse(fs.readFileSync(getConfigPath(), 'utf8'));
    } catch {
      return {};
    }
  })();

  const storageApiUrl = String(
    process.env.STORAGE_API_URL
      || process.env.VITE_STORAGE_API_URL
      || process.env.VITE_WORKER_URL
      || localEnv.STORAGE_API_URL
      || localEnv.VITE_STORAGE_API_URL
      || localEnv.VITE_WORKER_URL
      || activeCfg.storageApiUrl
      || ''
  ).trim().replace(/\/$/, '');

  const supabaseUrl = String(
    process.env.SUPABASE_URL
      || process.env.VITE_SUPABASE_URL
      || localEnv.SUPABASE_URL
      || localEnv.VITE_SUPABASE_URL
      || activeCfg.supabaseUrl
      || ''
  ).trim().replace(/\/$/, '');

  const supabaseAnonKey = String(
    process.env.SUPABASE_ANON_KEY
      || process.env.VITE_SUPABASE_ANON_KEY
      || localEnv.SUPABASE_ANON_KEY
      || localEnv.VITE_SUPABASE_ANON_KEY
      || activeCfg.supabaseAnonKey
      || ''
  ).trim();

  const workerToken = String(
    process.env.WORKER_TOKEN
      || process.env.VITE_WORKER_TOKEN
      || localEnv.WORKER_TOKEN
      || localEnv.VITE_WORKER_TOKEN
      || ''
  ).trim();

  return { storageApiUrl, supabaseUrl, supabaseAnonKey, workerToken };
}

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

function getOrCreateLaptopDeviceId(config) {
  if (config.deviceId) return config.deviceId;
  config.deviceId = `laptop-${os.hostname().replace(/[^a-zA-Z0-9_-]/g, '') || 'pc'}-${Date.now().toString(36)}`;
  saveConfig(config);
  return config.deviceId;
}

function getFreeDiskBytes(folder) {
  try {
    if (fs.statfsSync && folder && fs.existsSync(folder)) {
      const st = fs.statfsSync(folder);
      return Number(st.bavail) * Number(st.bsize);
    }
  } catch {}
  return null;
}

async function refreshHostSession(sess, cfg) {
  if (!sess?.refreshToken) return null;
  const { supabaseUrl, supabaseAnonKey } = getRuntimeConfig(cfg);
  if (!supabaseUrl || !supabaseAnonKey) return null;
  try {
    const res = await fetch(`${supabaseUrl}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: {
        apikey: supabaseAnonKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ refresh_token: sess.refreshToken }),
    });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    if (!data?.access_token) return null;
    const refreshed = {
      accessToken: data.access_token,
      refreshToken: data.refresh_token || sess.refreshToken,
      userId: data.user?.id || sess.userId,
    };
    saveEncryptedSession(refreshed);
    return refreshed;
  } catch {
    return null;
  }
}

async function callHostEdgeRpc(action, payload = {}) {
  let sess = loadEncryptedSession();
  if (!sess?.accessToken) return { ok: false, error: 'Not signed in' };
  const cfg = loadConfig();
  const { storageApiUrl } = getRuntimeConfig(cfg);
  if (!storageApiUrl) {
    return { ok: false, error: 'Storage server URL (STORAGE_API_URL) is not configured.' };
  }
  const devId = getOrCreateLaptopDeviceId(cfg);
  const doCall = (token) =>
    fetch(`${storageApiUrl}/api/rpc/${action}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'X-Device-Id': devId,
      },
      body: JSON.stringify(payload),
    });

  let res = await doCall(sess.accessToken);
  if (res.status === 401 && sess.refreshToken) {
    const refreshed = await refreshHostSession(sess, cfg);
    if (refreshed?.accessToken) {
      sess = refreshed;
      res = await doCall(sess.accessToken);
    }
  }
  return res.json().catch(() => ({ ok: false, message: `Server returned HTTP ${res.status}` }));
}

async function fetchCloudPendingItems(storageFolder) {
  const sess = loadEncryptedSession();
  if (!sess?.accessToken) return [];
  const { storageApiUrl } = getRuntimeConfig();
  if (!storageApiUrl) return [];
  const existingNames = new Set(listVaultItems(storageFolder).map((it) => path.basename(it.name)));
  const results = [];

  // 1. Fetch from real live Edge/Supabase item index (own + active family laptop members)
  try {
    const rpcData = await callHostEdgeRpc('list_vault_items');
    if (rpcData?.ok) {
      for (const r of rpcData.ownItems || []) {
        const ext = r.r2_key?.endsWith('.vlt3') ? '.vlt3' : '.vlt2';
        const fname = `${r.id}${ext}`;
        if (r.r2_key && r.sha256 && r.storage_status !== 'vault and host' && !existingNames.has(fname)) {
          results.push({
            id: r.id,
            filename: fname,
            encryptedSha256: r.sha256,
            dateTaken: r.created_at,
            sizeBytes: r.size_bytes || 0,
            downloadUrl: `${storageApiUrl}/object?key=${encodeURIComponent(r.r2_key)}`,
          });
        }
      }
      for (const m of rpcData.memberEncryptedItems || []) {
        const safeMember = String(m.user_name || 'Member').replace(/[^a-zA-Z0-9 _-]/g, '_').trim() || 'Member';
        const memberDir = path.join(storageFolder, 'Family', safeMember);
        fs.mkdirSync(memberDir, { recursive: true });
        const ext = m.r2_key?.endsWith('.vlt3') ? '.vlt3' : '.vlt2';
        const fname = `Family/${safeMember}/${m.id}${ext}`;
        if (m.r2_key && m.sha256 && m.storage_status !== 'vault and host' && !existingNames.has(path.basename(fname))) {
          results.push({
            id: m.id,
            filename: fname,
            encryptedSha256: m.sha256,
            dateTaken: m.created_at,
            sizeBytes: m.size_bytes || 0,
            lockedOnly: true,
            downloadUrl: `${storageApiUrl}/object?key=${encodeURIComponent(m.r2_key)}`,
          });
        }
      }
    }
  } catch {}
  return results;
}

function getDefaultDesktopFolder() {
  try {
    return path.join(app.getPath('desktop'), NEW_DEFAULT_PHOTOS_DIR_NAME);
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
    title: 'Subern Laptop',
    icon: path.join(__dirname, 'icon.png'),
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
  tray.setToolTip(`Subern Laptop — ${health.label}`);
  const contextMenu = Menu.buildFromTemplate([
    { label: `${dot} ${health.label}`, enabled: false },
    { label: health.detail, enabled: false },
    { type: 'separator' },
    {
      label: 'Open Subern Laptop',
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
      label: 'Quit Subern Laptop',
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
        const sess = loadEncryptedSession();
        const { workerToken } = getRuntimeConfig();
        const token = sess?.accessToken || workerToken;
        const headers = {};
        if (token) headers.Authorization = `Bearer ${token}`;
        if (offset > 0) headers.Range = `bytes=${offset}-`;
        const res = await fetch(item.downloadUrl, { headers });
        if (!res.ok) throw new Error(`Download failed (${res.status})`);
        const buf = new Uint8Array(await res.arrayBuffer());
        return { chunk: buf, done: true, total: offset + buf.length };
      },
      confirmWithVault: async ({ itemId, sha256 }) => {
        const sess = loadEncryptedSession();
        if (!sess?.accessToken || !itemId) return;
        await callHostEdgeRpc('confirm_vault_item', { item_id: itemId, verified_sha256: sha256 }).catch(() => {});
        const { supabaseUrl, supabaseAnonKey } = getRuntimeConfig();
        if (!supabaseUrl || !supabaseAnonKey) return;
        await fetch(`${supabaseUrl}/rest/v1/vault_items?id=eq.${encodeURIComponent(itemId)}`, {
          method: 'PATCH',
          headers: {
            apikey: supabaseAnonKey,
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
  const cfg = loadConfig();
  if (cfg.loggedIn) {
    const devId = getOrCreateLaptopDeviceId(cfg);
    callHostEdgeRpc('register_device', {
      id: devId,
      name: `${os.hostname()} Laptop`,
      type: 'laptop',
      free_disk_bytes: getFreeDiskBytes(cfg.storageFolder),
    }).catch(() => {});
  }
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

app.whenReady().then(async () => {
  if (!gotSingleInstanceLock) return;
  try {
    const legacy = await loadLegacyConstants();
    migrateLegacyHostData({
      userDataDir: app.getPath('userData'),
      desktopDir: app.getPath('desktop'),
      legacy,
    });
  } catch {
    // Continue startup even if legacy migration fails
  }

  installCrashGuard({ app, userDataDir: app.getPath('userData') });
  initAutoUpdater({ isPackaged: app.isPackaged });

  const config = loadConfig();
  try {
    if (typeof app.setAppUserModelId === 'function') {
      app.setAppUserModelId('com.subern.host');
    }
    app.setAsDefaultProtocolClient('subern');
  } catch {
    // Ignore on unsupported dev platforms
  }
  try {
    app.setLoginItemSettings({
      openAtLogin: config.launchAtStartup !== false,
      name: 'Subern Laptop',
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
  const sess = loadEncryptedSession();
  const hasActiveSession = Boolean(sess?.accessToken);
  const items = listVaultItems(config.storageFolder);
  return {
    ...config,
    loggedIn: Boolean(config.loggedIn && hasActiveSession),
    hasActiveSession,
    items,
  };
});

ipcMain.handle('login-host', async (_event, { email, password, mode = 'signin' }) => {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const { storageApiUrl, supabaseUrl, supabaseAnonKey } = getRuntimeConfig(loadConfig());
  if (!storageApiUrl && (!supabaseUrl || !supabaseAnonKey)) {
    return { error: 'Storage server URL (STORAGE_API_URL) is not configured.' };
  }
  try {
    let signedIn = false;
    if (storageApiUrl) {
      const endpoint = mode === 'signup' ? '/api/auth/signup' : '/api/auth/signin';
      const workerAuthRes = await fetch(`${storageApiUrl}${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: cleanEmail, password: String(password || '') }),
      });
      const workerData = await workerAuthRes.json().catch(() => null);
      if (workerData?.ok && workerData?.session?.access_token) {
        saveEncryptedSession({
          accessToken: workerData.session.access_token,
          refreshToken: workerData.session.refresh_token,
          userId: workerData.user?.id,
        });
        signedIn = true;
      } else if (workerData?.message) {
        return { error: workerData.message };
      }
    }

    if (!signedIn) {
      if (!supabaseUrl || !supabaseAnonKey) {
        return { error: 'Storage server URL (STORAGE_API_URL) is not configured.' };
      }
      const authRes = await fetch(`${supabaseUrl}/auth/v1/token?grant_type=password`, {
        method: 'POST',
        headers: {
          apikey: supabaseAnonKey,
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
    }
  } catch {
    return { error: 'Could not reach cloud. Check your internet connection.' };
  }

  const config = loadConfig();
  config.loggedIn = true;
  config.email = cleanEmail;
  getOrCreateLaptopDeviceId(config);
  saveConfig(config);
  sendHeartbeat();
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
    title: 'Choose Subern Storage Folder',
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
    title: 'Choose Folder to Import Into Subern Library',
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
        name: 'Subern Laptop',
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

ipcMain.handle('generate-family-code', async (_event, { ttlSeconds = 86400, maxUses = 10, quotaBytes = 50 * 1024 ** 3 } = {}) => {
  const config = loadConfig();
  const devId = getOrCreateLaptopDeviceId(config);
  const freeBytes = getFreeDiskBytes(config.storageFolder);

  await callHostEdgeRpc('register_device', {
    id: devId,
    name: `${os.hostname()} Laptop`,
    type: 'laptop',
    free_disk_bytes: freeBytes,
  });

  const ownerName = (config.email || 'Owner').split('@')[0];
  const reg = await callHostEdgeRpc('register_family_laptop', {
    device_id: devId,
    name: `${ownerName}'s family laptop`,
    owner_name: ownerName,
    default_quota_bytes: quotaBytes,
    free_disk_bytes: freeBytes,
  });
  if (!reg?.ok) {
    return { error: reg?.message || 'Sign in on this laptop first.' };
  }
  config.familyLaptopId = reg.laptop_id;
  saveConfig(config);

  const codeRes = await callHostEdgeRpc('create_laptop_code', {
    laptop_id: reg.laptop_id,
    device_id: devId,
    ttl_seconds: Number(ttlSeconds || 86400),
    max_uses: Number(maxUses || 10),
  });
  if (!codeRes?.ok) {
    return { error: codeRes?.message || 'Could not generate laptop code.' };
  }

  const entry = {
    id: `lap-${Date.now()}`,
    label: `${maxUses} phones max`,
    expiresAt: codeRes.expires_at,
    createdAt: new Date().toISOString(),
  };
  config.familyInvites = [entry, ...(config.familyInvites || [])].slice(0, 10);
  saveConfig(config);

  return { plainCode: codeRes.code, invite: entry, laptopId: reg.laptop_id, familyInvites: config.familyInvites };
});

ipcMain.handle('get-family-laptop-state', async () => {
  const config = loadConfig();
  const freeDiskBytes = getFreeDiskBytes(config.storageFolder);
  const st = await callHostEdgeRpc('get_my_family_state').catch(() => ({ ok: false }));
  const owned = (st?.laptops || []).find((l) => l.my_status === 'owner') || null;
  return { ok: Boolean(st?.ok), laptop: owned, freeDiskBytes };
});

ipcMain.handle('allow-family-phone', async (_event, { laptopId, memberUserId }) => {
  return callHostEdgeRpc('approve_laptop_member', { laptop_id: laptopId, member_user_id: memberUserId });
});

ipcMain.handle('decline-family-phone', async (_event, { laptopId, memberUserId }) => {
  return callHostEdgeRpc('decline_laptop_member', { laptop_id: laptopId, member_user_id: memberUserId });
});

ipcMain.handle('remove-family-phone', async (_event, { laptopId, memberUserId }) => {
  return callHostEdgeRpc('remove_laptop_member', { laptop_id: laptopId, member_user_id: memberUserId });
});
