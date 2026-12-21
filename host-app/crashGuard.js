const fs = require('node:fs');
const path = require('node:path');

/**
 * Remove any file paths, photo filenames, or key-like secrets before writing to disk.
 */
function sanitizeLogText(input) {
  let text = String(input || 'Unknown error');
  // Strip Windows and POSIX file paths
  text = text.replace(/[A-Za-z]:\\[^\s'"]+/g, '[path]');
  text = text.replace(/\/(?:Users|home|var|tmp|mnt|Volumes)\/[^\s'"]+/g, '[path]');
  // Strip common media/vault filenames
  text = text.replace(/\b[\w.-]+\.(?:jpg|jpeg|png|heic|webp|gif|mp4|mov|vlt1|vlt2|enc)\b/gi, '[file]');
  // Strip long hex/base64 strings (potential keys or hashes)
  text = text.replace(/\b[A-Fa-f0-9]{24,}\b/g, '[redacted]');
  text = text.replace(/\b[A-Za-z0-9+/=]{32,}\b/g, '[redacted]');
  return text.slice(0, 500);
}

function getCrashLogPath(userDataDir) {
  return path.join(userDataDir, 'crash.log');
}

function recordCrash(userDataDir, reason, err) {
  if (!userDataDir) return null;
  const logPath = getCrashLogPath(userDataDir);
  const entry = {
    timestamp: new Date().toISOString(),
    reason: sanitizeLogText(reason),
    message: sanitizeLogText(err?.message || err),
  };
  try {
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.appendFileSync(logPath, `${JSON.stringify(entry)}\n`, 'utf8');
  } catch {
    // Ignore disk errors while crashing
  }
  return entry;
}

function installCrashGuard({ app, userDataDir, relaunchFn }) {
  let restarting = false;
  const triggerRestart = (reason, err) => {
    if (restarting) return;
    restarting = true;
    recordCrash(userDataDir, reason, err);
    try {
      if (typeof relaunchFn === 'function') {
        relaunchFn();
      } else if (app) {
        app.relaunch({ args: ['--hidden'] });
        app.exit(0);
      }
    } catch {
      // Last resort
    }
  };

  process.on('uncaughtException', (err) => triggerRestart('uncaughtException', err));
  process.on('unhandledRejection', (err) => triggerRestart('unhandledRejection', err));
  if (app && typeof app.on === 'function') {
    app.on('render-process-gone', (_event, _webContents, details) => {
      triggerRestart(`render-process-gone:${details?.reason || 'unknown'}`, '');
    });
  }
  return { triggerRestart };
}

module.exports = {
  sanitizeLogText,
  getCrashLogPath,
  recordCrash,
  installCrashGuard,
};
