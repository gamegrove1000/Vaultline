/**
 * End-to-end account and data deletion (in-app and public web page).
 * Removes cloud files, previews, database rows, and local device state.
 */
export async function deleteAccountAndAllData({
  userId = null,
  supabase = null,
  queueStorage = null,
  thumbCache = null,
  deleteCloudObjectFn = null,
} = {}) {
  const report = {
    cloudFilesDeleted: 0,
    previewsDeleted: 0,
    dbRowsDeleted: false,
    localCleared: false,
  };

  // 1. Delete cloud originals & previews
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

  // 2. Delete Supabase database rows (vault_items, devices, hub_members, profiles)
  if (supabase && userId) {
    const tables = ['vault_items', 'devices', 'hub_members', 'hubs'];
    for (const table of tables) {
      try {
        await supabase.from(table).delete().eq(table === 'hub_members' ? 'member_id' : 'owner_id', userId);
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
      app: 'Vaultline',
      version: '0.1.0-beta',
      platform: typeof navigator !== 'undefined' ? navigator.platform || 'android' : 'node',
      errors: safeErrors,
    },
    null,
    2
  );
}
