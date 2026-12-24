const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const MIGRATION_MARKER_FILE = '.subern-migrated';
const MIGRATED_STATE_FILES = ['host-config.json', 'host-session.enc', 'host-sign-key.enc'];
const NEW_DEFAULT_PHOTOS_DIR_NAME = 'Subern Photos';

async function loadLegacyConstants() {
  const candidates = [
    path.join(__dirname, 'legacyCrypto.js'),
    path.resolve(__dirname, '../src/legacyCrypto.js'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return import(pathToFileURL(candidate).href);
    }
  }
  throw new Error('Unable to locate legacyCrypto.js');
}

function isNonEmptyDirectory(dirPath) {
  try {
    if (!dirPath || !fs.existsSync(dirPath)) return false;
    const stat = fs.statSync(dirPath);
    if (!stat.isDirectory()) return false;
    return fs.readdirSync(dirPath).length > 0;
  } catch {
    return false;
  }
}

function pathsMatch(a, b) {
  if (!a || !b) return false;
  const normA = path.resolve(String(a));
  const normB = path.resolve(String(b));
  return process.platform === 'win32'
    ? normA.toLowerCase() === normB.toLowerCase()
    : normA === normB;
}

/**
 * One-time migration from legacy host userData directory & default Desktop photos folder
 * into Subern Laptop without overwriting newer Subern data or orphaning non-empty backups.
 */
function migrateLegacyHostData({ userDataDir, desktopDir = '', legacy = {} } = {}) {
  if (!userDataDir) {
    return { migrated: false, alreadyMigrated: false, copiedFiles: [], storageFolderRewritten: false };
  }

  fs.mkdirSync(userDataDir, { recursive: true });
  const markerPath = path.join(userDataDir, MIGRATION_MARKER_FILE);
  if (fs.existsSync(markerPath)) {
    return { migrated: false, alreadyMigrated: true, copiedFiles: [], storageFolderRewritten: false };
  }

  const parentDir = path.dirname(userDataDir);
  const legacyDirNames = Array.isArray(legacy.LEGACY_HOST_USER_DATA_DIRS)
    ? legacy.LEGACY_HOST_USER_DATA_DIRS
    : [];
  const legacyPhotosDirName = legacy.LEGACY_HOST_PHOTOS_DIR_NAME || '';

  const copiedFiles = [];
  for (const dirName of legacyDirNames) {
    const legacyDir = path.join(parentDir, dirName);
    if (pathsMatch(legacyDir, userDataDir) || !fs.existsSync(legacyDir)) continue;
    for (const fileName of MIGRATED_STATE_FILES) {
      const src = path.join(legacyDir, fileName);
      const dst = path.join(userDataDir, fileName);
      if (!fs.existsSync(dst) && fs.existsSync(src)) {
        fs.copyFileSync(src, dst);
        copiedFiles.push(fileName);
      }
    }
  }

  let storageFolderRewritten = false;
  let preservedNonEmptyLegacyFolder = false;
  const targetConfigPath = path.join(userDataDir, 'host-config.json');

  if (desktopDir && legacyPhotosDirName && fs.existsSync(targetConfigPath)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(targetConfigPath, 'utf8'));
      const oldDefaultFolder = path.join(desktopDir, legacyPhotosDirName);
      const newDefaultFolder = path.join(desktopDir, NEW_DEFAULT_PHOTOS_DIR_NAME);

      if (cfg.storageFolder && pathsMatch(cfg.storageFolder, oldDefaultFolder)) {
        if (isNonEmptyDirectory(oldDefaultFolder)) {
          preservedNonEmptyLegacyFolder = true;
        } else {
          fs.mkdirSync(newDefaultFolder, { recursive: true });
          cfg.storageFolder = newDefaultFolder;
          fs.writeFileSync(targetConfigPath, JSON.stringify(cfg, null, 2), 'utf8');
          storageFolderRewritten = true;
        }
      }
    } catch {
      // Ignore malformed config during migration; loadConfig() handles fallback safely
    }
  }

  fs.writeFileSync(
    markerPath,
    JSON.stringify(
      {
        migratedAt: new Date().toISOString(),
        copiedFiles,
        storageFolderRewritten,
        preservedNonEmptyLegacyFolder,
      },
      null,
      2
    ),
    'utf8'
  );

  return {
    migrated: true,
    alreadyMigrated: false,
    copiedFiles,
    storageFolderRewritten,
    preservedNonEmptyLegacyFolder,
  };
}

module.exports = {
  MIGRATION_MARKER_FILE,
  MIGRATED_STATE_FILES,
  NEW_DEFAULT_PHOTOS_DIR_NAME,
  loadLegacyConstants,
  migrateLegacyHostData,
};
