/**
 * Redundancy rule:
 * An original is "safe" only when it exists on at least 2 Hosts,
 * OR on 1 Host plus the cloud vault (`inVault === true`).
 */
export function isRedundantSafe(item) {
  const hostCount = Array.isArray(item?.hostIds) ? item.hostIds.length : 0;
  if (hostCount >= 2) return true;
  if (hostCount >= 1 && Boolean(item?.inVault)) return true;
  return false;
}

/**
 * Plan automatic replication to a second Host and repair jobs
 * if a Host lost a file or failed an integrity check.
 */
export function planReplicationAndRepair({ items = [], hosts = [] }) {
  const healthyHosts = hosts.filter((h) => !h.revoked);
  const tasks = [];

  for (const item of items) {
    const currentHosts = new Set(item.hostIds || []);
    const corruptOn = new Set(item.corruptHostIds || []);

    // Remove corrupt copies from trusted set so they get repaired
    for (const badId of corruptOn) {
      currentHosts.delete(badId);
    }

    const sourceHostId = Array.from(currentHosts)[0] || null;
    if (!sourceHostId) continue;

    // 1. Repair any corrupt/lost Host copies first
    for (const badId of corruptOn) {
      if (healthyHosts.some((h) => h.id === badId)) {
        tasks.push({
          type: 'repair',
          itemId: item.id,
          fromHostId: sourceHostId,
          toHostId: badId,
        });
      }
    }

    // 2. Replicate until at least 2 Hosts hold a verified copy (when >= 2 Hosts exist)
    if (healthyHosts.length >= 2 && currentHosts.size < 2) {
      const target = healthyHosts.find((h) => !currentHosts.has(h.id));
      if (target) {
        tasks.push({
          type: 'replicate',
          itemId: item.id,
          fromHostId: sourceHostId,
          toHostId: target.id,
        });
      }
    }
  }

  return tasks;
}

export async function runReplicationAndRepair({ items, hosts, copyBetweenHostsFn }) {
  const tasks = planReplicationAndRepair({ items, hosts });
  const completed = [];

  for (const task of tasks) {
    await copyBetweenHostsFn(task);
    const item = items.find((i) => i.id === task.itemId);
    if (item) {
      item.hostIds = Array.from(new Set([...(item.hostIds || []), task.toHostId]));
      if (Array.isArray(item.corruptHostIds)) {
        item.corruptHostIds = item.corruptHostIds.filter((id) => id !== task.toHostId);
      }
    }
    completed.push(task);
  }

  return completed;
}
