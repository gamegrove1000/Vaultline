const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  MIGRATION_MARKER_FILE,
  NEW_DEFAULT_PHOTOS_DIR_NAME,
  loadLegacyConstants,
  migrateLegacyHostData,
} = require('../migration.js');
const {
  UPDATE_FEED_NAME,
  UPDATE_APP_TITLE,
  getUpdateFeedConfig,
} = require('../autoUpdate.js');

test('migrateLegacyHostData copies userData files, rewrites empty legacy photos folder, and is idempotent', async () => {
  const legacy = await loadLegacyConstants();
  assert.ok(Array.isArray(legacy.LEGACY_HOST_USER_DATA_DIRS));
  assert.ok(legacy.LEGACY_HOST_USER_DATA_DIRS.length > 0);
  assert.ok(legacy.LEGACY_HOST_PHOTOS_DIR_NAME);

  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'subern-mig-empty-'));
  const appDataRoot = path.join(sandbox, 'AppData');
  const desktopDir = path.join(sandbox, 'Desktop');
  const legacyUserData = path.join(appDataRoot, legacy.LEGACY_HOST_USER_DATA_DIRS[0]);
  const newUserData = path.join(appDataRoot, 'Subern Laptop');
  const oldPhotosDir = path.join(desktopDir, legacy.LEGACY_HOST_PHOTOS_DIR_NAME);
  const newPhotosDir = path.join(desktopDir, NEW_DEFAULT_PHOTOS_DIR_NAME);

  fs.mkdirSync(legacyUserData, { recursive: true });
  fs.mkdirSync(oldPhotosDir, { recursive: true }); // exists and is empty
  fs.mkdirSync(newUserData, { recursive: true });

  fs.writeFileSync(
    path.join(legacyUserData, 'host-config.json'),
    JSON.stringify({ loggedIn: true, email: 'user@example.com', storageFolder: oldPhotosDir }, null, 2),
    'utf8'
  );
  fs.writeFileSync(path.join(legacyUserData, 'host-session.enc'), Buffer.from('enc-session-old'));
  fs.writeFileSync(path.join(legacyUserData, 'host-sign-key.enc'), Buffer.from('enc-sign-old'));

  // Pre-existing sign key in target must NOT be overwritten
  fs.writeFileSync(path.join(newUserData, 'host-sign-key.enc'), Buffer.from('enc-sign-newer'));

  const res1 = migrateLegacyHostData({ userDataDir: newUserData, desktopDir, legacy });
  assert.equal(res1.migrated, true);
  assert.equal(res1.alreadyMigrated, false);
  assert.deepEqual(res1.copiedFiles.sort(), ['host-config.json', 'host-session.enc']);
  assert.equal(res1.storageFolderRewritten, true);
  assert.equal(fs.existsSync(path.join(newUserData, MIGRATION_MARKER_FILE)), true);
  assert.equal(
    fs.readFileSync(path.join(newUserData, 'host-session.enc'), 'utf8'),
    'enc-session-old'
  );
  assert.equal(
    fs.readFileSync(path.join(newUserData, 'host-sign-key.enc'), 'utf8'),
    'enc-sign-newer'
  );

  const migratedCfg = JSON.parse(fs.readFileSync(path.join(newUserData, 'host-config.json'), 'utf8'));
  assert.equal(path.resolve(migratedCfg.storageFolder), path.resolve(newPhotosDir));
  assert.equal(fs.existsSync(newPhotosDir), true);

  // Idempotent second run must not touch anything
  fs.writeFileSync(path.join(newUserData, 'host-session.enc'), Buffer.from('enc-session-updated'));
  const res2 = migrateLegacyHostData({ userDataDir: newUserData, desktopDir, legacy });
  assert.equal(res2.migrated, false);
  assert.equal(res2.alreadyMigrated, true);
  assert.equal(
    fs.readFileSync(path.join(newUserData, 'host-session.enc'), 'utf8'),
    'enc-session-updated'
  );

  fs.rmSync(sandbox, { recursive: true, force: true });
});

test('migrateLegacyHostData preserves non-empty legacy Desktop photos folder and rewrites missing folder', async () => {
  const legacy = await loadLegacyConstants();
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'subern-mig-nonempty-'));
  const appDataRoot = path.join(sandbox, 'AppData');
  const desktopDir = path.join(sandbox, 'Desktop');
  const legacyUserData = path.join(appDataRoot, legacy.LEGACY_HOST_USER_DATA_DIRS[1] || legacy.LEGACY_HOST_USER_DATA_DIRS[0]);
  const newUserData = path.join(appDataRoot, 'Subern Laptop');
  const oldPhotosDir = path.join(desktopDir, legacy.LEGACY_HOST_PHOTOS_DIR_NAME);

  fs.mkdirSync(legacyUserData, { recursive: true });
  fs.mkdirSync(oldPhotosDir, { recursive: true });
  fs.writeFileSync(path.join(oldPhotosDir, 'photo.vlt2'), Buffer.from('encrypted-data'));
  fs.writeFileSync(
    path.join(legacyUserData, 'host-config.json'),
    JSON.stringify({ loggedIn: true, storageFolder: oldPhotosDir }, null, 2),
    'utf8'
  );

  const res = migrateLegacyHostData({ userDataDir: newUserData, desktopDir, legacy });
  assert.equal(res.migrated, true);
  assert.equal(res.storageFolderRewritten, false);
  assert.equal(res.preservedNonEmptyLegacyFolder, true);

  const cfg = JSON.parse(fs.readFileSync(path.join(newUserData, 'host-config.json'), 'utf8'));
  assert.equal(path.resolve(cfg.storageFolder), path.resolve(oldPhotosDir));

  // Missing legacy photos folder case
  const sandboxMissing = fs.mkdtempSync(path.join(os.tmpdir(), 'subern-mig-missing-'));
  const legacyMissingUD = path.join(sandboxMissing, 'AppData', legacy.LEGACY_HOST_USER_DATA_DIRS[0]);
  const newMissingUD = path.join(sandboxMissing, 'AppData', 'Subern Laptop');
  const missingDesktop = path.join(sandboxMissing, 'Desktop');
  fs.mkdirSync(legacyMissingUD, { recursive: true });
  fs.writeFileSync(
    path.join(legacyMissingUD, 'host-config.json'),
    JSON.stringify({ storageFolder: path.join(missingDesktop, legacy.LEGACY_HOST_PHOTOS_DIR_NAME) }, null, 2),
    'utf8'
  );
  const resMissing = migrateLegacyHostData({ userDataDir: newMissingUD, desktopDir: missingDesktop, legacy });
  assert.equal(resMissing.storageFolderRewritten, true);
  const missingCfg = JSON.parse(fs.readFileSync(path.join(newMissingUD, 'host-config.json'), 'utf8'));
  assert.equal(
    path.resolve(missingCfg.storageFolder),
    path.resolve(path.join(missingDesktop, NEW_DEFAULT_PHOTOS_DIR_NAME))
  );

  fs.rmSync(sandbox, { recursive: true, force: true });
  fs.rmSync(sandboxMissing, { recursive: true, force: true });
});

test('autoUpdate feed metadata uses Subern Laptop / subern-laptop', () => {
  assert.equal(UPDATE_FEED_NAME, 'subern-laptop');
  assert.equal(UPDATE_APP_TITLE, 'Subern Laptop');
  const cfg = getUpdateFeedConfig({ baseUrl: 'https://updates.example.com/' });
  assert.equal(cfg.url, 'https://updates.example.com/subern-laptop');
});
