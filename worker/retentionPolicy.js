export const DEFAULT_RETENTION_DAYS = 30;
export const DEFAULT_RECENT_CAP_BYTES = 5 * 1024 * 1024 * 1024; // 5 GB

/**
 * Determine which confirmed R2 originals should be deleted:
 * - Never deletes any item where `confirmedOnHost !== true`
 * - Deletes confirmed originals older than `retentionDays` (default 30 days)
 * - Deletes oldest confirmed originals first if total confirmed bytes exceed `capBytes` (default 5 GB)
 */
export function selectOriginalsToDelete(
  items,
  {
    capBytes = DEFAULT_RECENT_CAP_BYTES,
    retentionDays = DEFAULT_RETENTION_DAYS,
    nowMs = Date.now(),
  } = {}
) {
  const maxAgeMs = retentionDays * 24 * 60 * 60 * 1000;
  const toDelete = [];
  const withinAge = [];

  for (const item of items || []) {
    // Safety invariant: NEVER delete an original that the Host has not confirmed
    if (!item.confirmedOnHost || !item.r2Key) continue;

    const confirmedAt = item.confirmedAt || item.createdAt || nowMs;
    if (nowMs - confirmedAt > maxAgeMs) {
      toDelete.push(item);
    } else {
      withinAge.push({ ...item, confirmedAt });
    }
  }

  // Sort oldest confirmed first; keep newest up to capBytes
  withinAge.sort((a, b) => a.confirmedAt - b.confirmedAt);
  let totalBytes = withinAge.reduce((sum, item) => sum + (item.sizeBytes || 0), 0);

  for (const item of withinAge) {
    if (totalBytes <= capBytes) break;
    toDelete.push(item);
    totalBytes -= item.sizeBytes || 0;
  }

  return {
    toDelete,
    remainingBytes: Math.max(0, totalBytes),
  };
}
