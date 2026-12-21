const { app, BrowserWindow, Tray, Menu, ipcMain, dialog, nativeImage, safeStorage, shell, powerMonitor, powerSaveBlocker } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { syncVaultItems } = require('./syncEngine.js');
const { importFromFolder } = require('./importEngine.js');
const { HostTransferManager } = require('./transferManager.js');

let mainWindow = null;
let tray = null;
let isQuitting = false;
let transferManager = null;
let powerBlockerId = null;
let networkOnline = true;
let networkMetered = false;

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

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 680,
    height: 600,
    title: 'Vaultline Host',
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

function createTray() {
  const iconPath = path.join(__dirname, 'tray-icon.png');
  const icon = nativeImage.createFromPath(iconPath);
  tray = new Tray(icon);
  tray.setToolTip('Vaultline Host — Running in background');

  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Open Vaultline Host',
      click: () => {
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
        }
      },
    },
    { type: 'separator' },
    {
      label: 'Quit Vaultline Host',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(contextMenu);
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
        if (active && powerBlockerId === null) {
          powerBlockerId = powerSaveBlocker.start('prevent-app-suspension');
        } else if (!active && powerBlockerId !== null) {
          if (powerSaveBlocker.isStarted(powerBlockerId)) {
            powerSaveBlocker.stop(powerBlockerId);
          }
          powerBlockerId = null;
        }
      },
      onStatusChange: (status) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('transfer-status', status);
        }
      },
      downloadChunk: async (item, offset) => {
        const res = await fetch(item.downloadUrl, {
          headers: offset > 0 ? { Range: `bytes=${offset}-` } : {},
        });
        if (!res.ok) throw new Error(`Download failed (${res.status})`);
        const buf = new Uint8Array(await res.arrayBuffer());
        return { chunk: buf, done: true, total: offset + buf.length };
      },
    });
  }
  transferManager.storageFolder = config.storageFolder;
  transferManager.settings.onlyWhenPluggedIn = Boolean(config.onlyWhenPluggedIn);
  transferManager.settings.wifiOnly = Boolean(config.wifiOnly);
  return transferManager;
}

function triggerHostCheck(reason = 'manual') {
  const config = loadConfig();
  if (!config.loggedIn || !config.storageFolder) return;
  const tm = ensureTransferManager();
  if (tm.queue.length > 0 && !tm.paused) {
    tm.processQueue().catch(() => {});
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('transfer-status', { ...tm.getStatus(), lastTrigger: reason });
  }
}

app.whenReady().then(() => {
  const config = loadConfig();
  try {
    app.setLoginItemSettings({ openAtLogin: config.launchAtStartup !== false });
  } catch {
    // Ignore on unsupported dev platforms
  }
  createWindow();
  createTray();
  ensureTransferManager();
  triggerHostCheck('startup');

  powerMonitor.on('resume', () => triggerHostCheck('power-resume'));
  powerMonitor.on('unlock-screen', () => triggerHostCheck('unlock'));
  setInterval(() => triggerHostCheck('timer-60s'), 60_000);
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

ipcMain.handle('login-host', (_event, { email }) => {
  const config = loadConfig();
  config.loggedIn = true;
  config.email = String(email || '').trim();
  saveConfig(config);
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

ipcMain.handle('trigger-sync-now', (_event, { pendingItems = [], priorityIds = [] } = {}) => {
  const tm = ensureTransferManager();
  if (pendingItems.length > 0) {
    tm.enqueueMissing(pendingItems, { priorityIds });
  }
  tm.resume();
  return tm.getStatus();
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
      app.setLoginItemSettings({ openAtLogin: config.launchAtStartup });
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
