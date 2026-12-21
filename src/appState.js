import sodium from 'libsodium-wrappers-sumo';
import { supabase } from './supabaseClient.js';
import { queueStorage } from './queueStorage.js';
import { wipeSessionKey } from './crypto.js';

let initialized = false;

export const appState = {
  sodium: null,
  supabase,
  queueStorage,
  /** Unlocked 32-byte account key held in memory ONLY — never written to disk or logged */
  accountKey: null,
  /** Optional prederived { key, salt } for legacy VLT2 compatibility in-session */
  prederivedBatchKey: null,
  /** Key cache Map<saltHex, Uint8Array> for decrypting legacy VLT1/VLT2 items without re-running Argon2id */
  legacyKeyCache: new Map(),
  sessionCacheKey: null,
  /** Kept only transiently if needed for legacy VLT1/VLT2 fallback; wiped on lock */
  unlockedPassword: null,
  decryptedPhotos: [],
  activeTab: 'home',
  scrollPositions: new Map(),
};

/**
 * Wipe all in-memory keys on lock.
 */
export function lockSessionKeys() {
  wipeSessionKey(appState.accountKey);
  wipeSessionKey(appState.sessionCacheKey);
  if (appState.prederivedBatchKey?.key) wipeSessionKey(appState.prederivedBatchKey.key);
  for (const k of appState.legacyKeyCache.values()) {
    wipeSessionKey(k);
  }
  appState.legacyKeyCache.clear();
  appState.accountKey = null;
  appState.sessionCacheKey = null;
  appState.prederivedBatchKey = null;
  appState.unlockedPassword = null;
}

/**
 * Initialize libsodium & shared storage ONCE at app startup.
 */
export async function initSharedRuntime() {
  if (initialized) return appState;
  await sodium.ready;
  appState.sodium = sodium;
  initialized = true;
  return appState;
}
