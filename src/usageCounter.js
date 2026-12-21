/**
 * Quiet per-user usage counter (vault bytes, bandwidth bytes, item count).
 * No limits, pricing, or billing enforced now.
 */
export class UsageCounter {
  constructor(storage) {
    this.storage = storage;
  }

  async loadAll() {
    return (await this.storage.load()) || {};
  }

  async recordUpload(userId, bytes) {
    const all = await this.loadAll();
    const cur = all[userId] || { vaultBytes: 0, bandwidthBytes: 0, itemCount: 0 };
    cur.vaultBytes += bytes;
    cur.bandwidthBytes += bytes;
    cur.itemCount += 1;
    all[userId] = cur;
    await this.storage.save(all);
    return cur;
  }

  async recordDownload(userId, bytes) {
    const all = await this.loadAll();
    const cur = all[userId] || { vaultBytes: 0, bandwidthBytes: 0, itemCount: 0 };
    cur.bandwidthBytes += bytes;
    all[userId] = cur;
    await this.storage.save(all);
    return cur;
  }

  async getTotals() {
    const all = await this.loadAll();
    return Object.values(all).reduce(
      (acc, u) => ({
        users: acc.users + 1,
        vaultBytes: acc.vaultBytes + (u.vaultBytes || 0),
        bandwidthBytes: acc.bandwidthBytes + (u.bandwidthBytes || 0),
        itemCount: acc.itemCount + (u.itemCount || 0),
      }),
      { users: 0, vaultBytes: 0, bandwidthBytes: 0, itemCount: 0 }
    );
  }

  /**
   * Server-aligned admin guard: normal users are always rejected.
   */
  async getAdminTotals({ callerRole = 'user' } = {}) {
    if (callerRole !== 'admin') {
      throw new Error('Forbidden: admin role required');
    }
    return this.getTotals();
  }
}
