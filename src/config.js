function readStaticViteEnv(key) {
  try {
    if (typeof import.meta === 'undefined' || !import.meta.env) return '';
    if (key === 'VITE_STORAGE_API_URL') return String(import.meta.env.VITE_STORAGE_API_URL || '').trim();
    if (key === 'VITE_WORKER_URL') return String(import.meta.env.VITE_WORKER_URL || '').trim();
    if (key === 'VITE_APP_BASE_URL') return String(import.meta.env.VITE_APP_BASE_URL || '').trim();
  } catch {
    // ignore in non-Vite environments
  }
  return '';
}

function readEnvKey(key) {
  if (typeof window !== 'undefined' && window.__SUBERN_CONFIG__ && window.__SUBERN_CONFIG__[key]) {
    return String(window.__SUBERN_CONFIG__[key]).trim();
  }
  if (typeof globalThis !== 'undefined' && globalThis.__SUBERN_CONFIG__ && globalThis.__SUBERN_CONFIG__[key]) {
    return String(globalThis.__SUBERN_CONFIG__[key]).trim();
  }
  const viteVal = readStaticViteEnv(key);
  if (viteVal) return viteVal;
  try {
    if (typeof process !== 'undefined' && process.env && process.env[key]) {
      return String(process.env[key]).trim();
    }
  } catch {
    // ignore in browser environments
  }
  return '';
}

function normalizeUrl(raw) {
  return String(raw || '').trim().replace(/\/+$/, '');
}

export const MISSING_STORAGE_API_URL_MESSAGE = 'Storage service URL (STORAGE_API_URL) is not configured.';

export function getStorageApiUrl() {
  const keys = [
    'VITE_STORAGE_API_URL',
    'STORAGE_API_URL',
    'VITE_WORKER_URL',
    'WORKER_URL',
    'storageApiUrl',
    'workerUrl',
  ];
  for (const key of keys) {
    const val = normalizeUrl(readEnvKey(key));
    if (val) return val;
  }
  return '';
}

export function getAppBaseUrl() {
  const keys = [
    'VITE_APP_BASE_URL',
    'APP_BASE_URL',
    'appBaseUrl',
  ];
  for (const key of keys) {
    const val = normalizeUrl(readEnvKey(key));
    if (val) return val;
  }
  if (typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null') {
    return normalizeUrl(window.location.origin);
  }
  return '';
}

export const STORAGE_API_URL = getStorageApiUrl();
export const APP_BASE_URL = getAppBaseUrl();
