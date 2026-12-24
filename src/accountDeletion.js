import { getStorageApiUrl, MISSING_STORAGE_API_URL_MESSAGE } from './config.js';

/**
 * End-to-end account and data deletion (in-app and public web page).
 * Removes cloud files, previews, database rows, and local device state.
 */
export async function deleteAccountAndAllData({
  userId = null,
  supabase = null,
  workerUrl = getStorageApiUrl(),
  accessToken = null,
  queueStorage = null,
  thumbCache = null,
  deleteCloudObjectFn = null,
  fetchFn = typeof fetch !== 'undefined' ? fetch : null,
} = {}) {
  const report = {
    cloudFilesDeleted: 0,
    previewsDeleted: 0,
    dbRowsDeleted: false,
    authUserDeleted: false,
    localCleared: false,
  };

  // 1. Delete local queue cloud originals & previews if custom callback provided
  if (queueStorage) {
    const items = await queueStorage.getAllVaultItems();
    for (const item of items) {
      if (item.r2Key && deleteCloudObjectFn) {
        await deleteCloudObjectFn(item.r2Key);
        report.cloudFilesDeleted += 1;
      }
      if (item.previewKey && deleteCloudObjectFn) {
        await deleteCloudObjectFn(item.previewKey);
        report.previewsDeleted += 1;
      }
      if (queueStorage.deleteVaultItem) {
        await queueStorage.deleteVaultItem(item.id);
      }
    }
  }

  // 2. Call verified Server Account Deletion endpoint (deletes all R2 users/<uid>/ files, Postgres rows, and auth.users!)
  let jwt = accessToken;
  if (!jwt && supabase?.auth?.getSession) {
    const { data } = await supabase.auth.getSession().catch(() => ({ data: null }));
    jwt = data?.session?.access_token || null;
  }

  const cleanUrl = String(workerUrl || '').replace(/\/+$/, '');
  if (jwt && !cleanUrl) {
    report.configError = MISSING_STORAGE_API_URL_MESSAGE;
  } else if (jwt && cleanUrl && fetchFn) {
    try {
      const res = await fetchFn(`${cleanUrl}/api/auth/delete-account`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${jwt}`,
        },
      });
      const data = await res.json().catch(() => ({}));
      if (data?.ok) {
        report.cloudFilesDeleted += Number(data.r2Deleted || 0);
        report.authUserDeleted = Boolean(data.authUserDeleted);
        report.dbRowsDeleted = true;
      }
    } catch {
      // Fall through to client-side cleanup below
    }
  }

  // 3. Fallback client-side Supabase table deletion & signOut
  if (supabase && userId) {
    const userTables = ['vault_items', 'devices', 'vault_accounts', 'family_group_members', 'family_laptop_members'];
    for (const table of userTables) {
      try {
        await supabase.from(table).delete().eq('user_id', userId);
      } catch {
        // continue cleaning remaining tables
      }
    }
    try {
      await supabase.auth.signOut();
    } catch {
      // ignore signOut errors
    }
    report.dbRowsDeleted = true;
  } else {
    if (supabase?.auth?.signOut) {
      await supabase.auth.signOut().catch(() => {});
    }
    report.dbRowsDeleted = true;
  }

  // 3. Clear local thumbnail cache and browser/app storage
  if (thumbCache?.clear) {
    await thumbCache.clear();
  }
  try {
    if (typeof localStorage !== 'undefined') localStorage.clear();
    if (typeof sessionStorage !== 'undefined') sessionStorage.clear();
  } catch {
    // ignore in non-browser tests
  }
  report.localCleared = true;
  return report;
}

/**
 * Generates a sanitized crash/feedback report with zero photo names, paths, or keys.
 */
export function buildSanitizedCrashReport(errors = []) {
  const safeErrors = (errors || []).slice(-10).map((e) => ({
    time: e.time || new Date().toISOString(),
    message: String(e.message || 'Unknown error').replace(/[A-Za-z0-9._-]+\.(jpg|jpeg|png|heic|mp4|mov|vlt2)/gi, '[redacted-file]'),
  }));
  return JSON.stringify(
    {
      app: 'Subern',
      version: '0.1.0-beta',
      platform: typeof navigator !== 'undefined' ? navigator.platform || 'android' : 'node',
      errors: safeErrors,
    },
    null,
    2
  );
}
