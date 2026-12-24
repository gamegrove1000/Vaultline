/**
 * Stores the device's private key encrypted inside IndexedDB using a
 * non-extractable WebCrypto AES-GCM key, keeping privateKeyB64 out of localStorage.
 */

import { migrateAsyncStorage } from './storageMigration.js';

const DB_NAME = 'subern_keystore_v1';
const STORE_NAME = 'keys';

async function openKeyDb() {
  await migrateAsyncStorage();
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE_NAME)) {
        req.result.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function idbGet(db, key) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(key);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

function idbSet(db, key, val) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(val, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function getOrCreateWrappingKey(db) {
  const existing = await idbGet(db, 'wrap_key');
  if (existing) return existing;
  const key = await crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    false, // non-extractable
    ['encrypt', 'decrypt']
  );
  await idbSet(db, 'wrap_key', key);
  return key;
}

export async function savePrivateDeviceKey(privateKeyB64) {
  if (typeof indexedDB === 'undefined' || !globalThis.crypto?.subtle) return false;
  const db = await openKeyDb();
  const key = await getOrCreateWrappingKey(db);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(privateKeyB64);
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoded);
  await idbSet(db, 'device_private_key', {
    iv: Array.from(iv),
    data: Array.from(new Uint8Array(ciphertext)),
  });
  db.close();
  return true;
}

export async function loadPrivateDeviceKey() {
  if (typeof indexedDB === 'undefined' || !globalThis.crypto?.subtle) return null;
  const db = await openKeyDb();
  const record = await idbGet(db, 'device_private_key');
  if (!record) {
    db.close();
    return null;
  }
  const key = await getOrCreateWrappingKey(db);
  const iv = new Uint8Array(record.iv);
  const data = new Uint8Array(record.data);
  const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, data);
  db.close();
  return new TextDecoder().decode(plainBuf);
}
