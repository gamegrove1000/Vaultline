function initAutoUpdater({ isPackaged = false } = {}) {
  if (!isPackaged) {
    return { active: false, reason: 'dev-mode' };
  }
  try {
    const { autoUpdater } = require('electron-updater');
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.logger = null; // Never log user paths or filenames

    const safeCheck = () => {
      autoUpdater.checkForUpdatesAndNotify().catch(() => {});
    };

    safeCheck();
    const timer = setInterval(safeCheck, 6 * 60 * 60 * 1000);
    if (typeof timer.unref === 'function') timer.unref();
    return { active: true };
  } catch {
    return { active: false, reason: 'updater-unavailable' };
  }
}

module.exports = { initAutoUpdater };
