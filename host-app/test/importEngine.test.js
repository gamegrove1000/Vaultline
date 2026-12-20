const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { importFromFolder } = require('../importEngine.js');

async function getSodium() {
  const mod = await import('libsodium-wrappers-sumo');
  const sodium = mod.default;
  await sodium.ready;
  return sodium;
}

test('importFromFolder skips duplicates, encrypts photo & video locally, and uploads only preview+index', async () => {
  const sodium = await getSodium();
  const masterKey = sodium.randombytes_buf(32);

  const srcDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vaultline-src-'));
  const hostDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vaultline-lib-'));

  fs.writeFileSync(path.join(srcDir, 'photo1.jpg'), Buffer.from([1, 2, 3, 4]));
  fs.writeFileSync(path.join(srcDir, 'photo1-dup.jpg'), Buffer.from([1, 2, 3, 4]));
  fs.writeFileSync(path.join(srcDir, 'clip.mp4'), Buffer.from([5, 6, 7, 8, 9]));

  const uploadedIndexes = [];
  const res = await importFromFolder({
    sourceFolder: srcDir,
    storageFolder: hostDir,
    masterKey,
    uploadPreviewAndIndex: async (entry) => {
      uploadedIndexes.push(entry);
    },
  });

  assert.equal(res.processed, 3);
  assert.equal(res.imported, 2);
  assert.equal(res.skipped, 1);

  assert.equal(uploadedIndexes.length, 2);
  for (const entry of uploadedIndexes) {
    assert.equal(entry.originalBytes, undefined);
    assert.equal(entry.storageStatus, 'host only');
  }

  fs.rmSync(srcDir, { recursive: true, force: true });
  fs.rmSync(hostDir, { recursive: true, force: true });
});
