import sodium from 'libsodium-wrappers-sumo';
import { supabase } from './supabaseClient.js';
import { queueStorage } from './queueStorage.js';

let initialized = false;

export const appState = {
  sodium: null,
  supabase,
  queueStorage,
  unlockedPassword: null,
  sessionCacheKey: null,
  decryptedPhotos: [],
  activeTab: 'home',
  scrollPositions: new Map(),
};

/**
 * Initialize libsodium & shared storage ONCE at app startup.
 */
export async function initSharedRuntime() {
  if (initialized) return appState;
  await sodium.ready;
  appState.sodium = sodium;
  try {
    const sess = sessionStorage.getItem('vaultline_session_unlock_v1');
    if (sess) appState.unlockedPassword = sess;
  } catch {
    // ignore
  }
  initialized = true;
  return appState;
}
