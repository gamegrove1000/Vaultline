const fs = require('node:fs');
const path = require('node:path');
const { hashDiskFileSha256 } = require('./syncEngine.js');

function sanitizeFilename(name) {
  return String(name || 'item').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
}

async function signConfirmation({ item, hostDeviceId, signPrivateKey }) {
  const mod = await import('libsodium-wrappers-sumo');
  const sodium = mod.default;
  await sodium.ready;
  const payload = JSON.stringify({
    action: 'confirmed',
    itemId: item.id,
    encryptedSha256: item.encryptedSha256,
    hostDeviceId,
    timestamp: new Date().toISOString(),
  });
  const sig = sodium.crypto_sign_detached(
    new TextEncoder().encode(payload),
    signPrivateKey
  );
  return {
    payload,
    signature: sodium.to_base64(sig),
  };
}

/**
 * Member files on the Family Laptop are ALWAYS stored locked (encrypted)
 * inside `Family/<member name>/`, even if the owner uses Visible folder mode
 * for their own photos.
 */
function getMemberLockedFolder(storageFolder, memberName) {
  const safeName = sanitizeFilename(memberName || 'Member');
  return path.join(storageFolder, 'Family', safeName);
}

function canOwnerPreviewMemberFile() {
  return false;
}

async function syncMemberEncryptedItem({
  item,
  memberName,
  storageFolder,
  hostDeviceId,
  signPrivateKey,
  downloadEncryptedFile,
  confirmWithVault,
}) {
  const targetDir = getMemberLockedFolder(storageFolder, memberName);
  fs.mkdirSync(targetDir, { recursive: true });

  const safeFile = sanitizeFilename(item.id || 'item');
  const partPath = path.join(targetDir, `${safeFile}.vlt2.part`);
  const finalPath = path.join(targetDir, `${safeFile}.vlt2`);

  await downloadEncryptedFile(item, partPath);
  const actualSha = await hashDiskFileSha256(partPath);
  if (actualSha !== item.encryptedSha256) {
    fs.rmSync(partPath, { force: true });
    throw new Error('Encrypted file check failed; will not confirm.');
  }

  fs.renameSync(partPath, finalPath);
  const signed = await signConfirmation({ item, hostDeviceId, signPrivateKey });
  await confirmWithVault({
    itemId: item.id,
    encryptedSha256: item.encryptedSha256,
    hostDeviceId,
    lockedOnly: true,
    ...signed,
  });

  return {
    finalPath,
    lockedOnly: true,
    ownerReadable: false,
  };
}

/**
 * Detect files removed by hand from `Family/<member name>/` so we flag them
 * as "Missing" instead of silently deleting anything.
 */
function scanMemberFolderForMissingFiles({ storageFolder, memberName, expectedItemIds = [] }) {
  const targetDir = getMemberLockedFolder(storageFolder, memberName);
  const missing = [];
  for (const id of expectedItemIds) {
    const safeFile = `${sanitizeFilename(id)}.vlt2`;
    if (!fs.existsSync(path.join(targetDir, safeFile))) {
      missing.push(id);
    }
  }
  return missing;
}

module.exports = {
  getMemberLockedFolder,
  canOwnerPreviewMemberFile,
  syncMemberEncryptedItem,
  scanMemberFolderForMissingFiles,
};
