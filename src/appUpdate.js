/**
 * App update & minimum-supported-version checker (Part 7).
 */
export const CURRENT_APP_VERSION = '0.1.0';
export const PLAY_STORE_URL = 'https://play.google.com/store/apps/details?id=com.vaultline.app';

export function compareSemver(a, b) {
  const pa = String(a || '0.0.0').split('.').map((n) => Number(n) || 0);
  const pb = String(b || '0.0.0').split('.').map((n) => Number(n) || 0);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

export function evaluateAppUpdate({
  currentVersion = CURRENT_APP_VERSION,
  minSupportedVersion = '0.1.0',
  latestVersion = CURRENT_APP_VERSION,
} = {}) {
  if (compareSemver(currentVersion, minSupportedVersion) < 0) {
    return {
      status: 'force_update',
      blockUploads: true,
      title: 'Please update to keep your photos safe',
      buttonLabel: 'Update now',
      storeUrl: PLAY_STORE_URL,
    };
  }
  if (compareSemver(currentVersion, latestVersion) < 0) {
    return {
      status: 'optional_update',
      blockUploads: false,
      title: 'A new version is ready',
      buttonLabel: 'Update',
      storeUrl: PLAY_STORE_URL,
    };
  }
  return {
    status: 'up_to_date',
    blockUploads: false,
    title: 'Up to date',
    buttonLabel: '',
    storeUrl: PLAY_STORE_URL,
  };
}
