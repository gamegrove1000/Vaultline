import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { requestTransferToLaptop } from '../src/transferCommands.js';
import { executeFreeUpSpace } from '../src/restoreAndFreeSpace.js';
import { moveToTrash, restoreFromTrash } from '../src/cleanup.js';
import { generateRecoveryAndMasterKey, recoveryPhraseToMasterKey, createKeyCheck, verifyMasterKey } from '../src/crypto.js';

test('Simple App Check 2 & 3: Home screen has greeting, 3 big buttons, Laptop card, and no jargon', () => {
  const homeHtml = fs.readFileSync('index.html', 'utf8');
  assert.match(homeHtml, /Upload photos/);
  assert.match(homeHtml, /My photos/);
  assert.match(homeHtml, /Keys/);
  assert.match(homeHtml, /Send photos to laptop/);
  assert.equal(/\bHost\b/i.test(homeHtml), false);
  assert.equal(/\bpairing\b/i.test(homeHtml), false);
  assert.equal(/\bvault\b/i.test(homeHtml.replace(/Vaultline/g, '')), false);
});

test('Simple App Check 4: Send all photos to laptop online vs offline honesty', async () => {
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };

  const off = await requestTransferToLaptop({ itemIds: ['a'], hostOnline: false, storage });
  assert.equal(off.status, 'waiting');

  const on = await requestTransferToLaptop({ itemIds: ['b'], hostOnline: true, storage });
  assert.equal(on.status, 'started');
});

test('Simple App Check 5: Free up phone space refuses unverified items', async () => {
  let deleted = 0;
  const res = await executeFreeUpSpace({
    candidates: [{ id: 'p1', filename: 'a.jpg', sha256: 'abc', storageStatus: 'vault and host', localSizeBytes: 100 }],
    isOnlineFn: () => false,
    verifyHostHashFn: async () => true,
    deletePhoneCopyFn: async () => { deleted += 1; },
    moveToTrashFn: async () => {},
  });
  assert.equal(deleted, 0);
  assert.equal(res.abortedOffline, true);
});

test('Simple App Check 6: Delete goes to Trash with Undo, and Keys verify/recover works', async () => {
  let items = [{ id: 't1', filename: 'pic.jpg', trashed: false }];
  items = moveToTrash(items, ['t1']);
  assert.equal(items[0].trashed, true);
  items = restoreFromTrash(items, ['t1']);
  assert.equal(items[0].trashed, false);

  const { phrase, masterKey } = await generateRecoveryAndMasterKey();
  const check = await createKeyCheck(masterKey);
  const restored = await recoveryPhraseToMasterKey(phrase);
  assert.equal(await verifyMasterKey(restored, check), true);
});

test('Simple App Check 7 & 8: Reduce motion fallback exists and Advanced settings keep hidden tools', () => {
  const baseCss = fs.readFileSync('src/styles/base.css', 'utf8');
  assert.match(baseCss, /prefers-reduced-motion:\s*reduce/);

  const laptopHtml = fs.readFileSync('devices.html', 'utf8');
  assert.match(laptopHtml, /Settings &rsaquo; Advanced/);
  assert.match(laptopHtml, /id="devices-list"/);

  const hostHtml = fs.readFileSync('host-app/index.html', 'utf8');
  assert.match(hostHtml, /<summary[^>]*>Advanced<\/summary>/);
  assert.match(hostHtml, /id="items-list"/);
});
