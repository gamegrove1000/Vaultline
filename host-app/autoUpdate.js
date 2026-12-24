const UPDATE_FEED_NAME = 'subern-laptop';
const UPDATE_APP_TITLE = 'Subern Laptop';

function getUpdateFeedConfig({ baseUrl = process.env.SUBERN_UPDATE_URL || '' } = {}) {
  const cleanBase = String(baseUrl || '').trim().replace(/\/$/, '');
  return {
    feedName: UPDATE_FEED_NAME,
    productName: UPDATE_APP_TITLE,
    url: cleanBase ? `${cleanBase}/${UPDATE_FEED_NAME}` : '',
  };
}

function initAutoUpdater({ isPackaged = false, feedUrl = '' } = {}) {
  if (!isPackaged) {
    return { active: false, reason: 'dev-mode', feedName: UPDATE_FEED_NAME };
  }
  try {
    const { autoUpdater } = require('electron-updater');
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.logger = null; // Never log user paths or filenames
    autoUpdater.channel = UPDATE_FEED_NAME;

    const feedConfig = getUpdateFeedConfig({ baseUrl: feedUrl || process.env.SUBERN_UPDATE_URL || '' });
    if (feedConfig.url) {
      autoUpdater.setFeedURL({ provider: 'generic', url: feedConfig.url, channel: UPDATE_FEED_NAME });
    }

    const safeCheck = () => {
      autoUpdater.checkForUpdatesAndNotify().catch(() => {});
    };

    safeCheck();
    const timer = setInterval(safeCheck, 6 * 60 * 60 * 1000);
    if (typeof timer.unref === 'function') timer.unref();
    return { active: true, feedName: UPDATE_FEED_NAME, productName: UPDATE_APP_TITLE };
  } catch {
    return { active: false, reason: 'updater-unavailable', feedName: UPDATE_FEED_NAME };
  }
}

module.exports = {
  UPDATE_FEED_NAME,
  UPDATE_APP_TITLE,
  getUpdateFeedConfig,
  initAutoUpdater,
};
