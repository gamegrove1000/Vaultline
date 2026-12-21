/**
 * Stage-by-stage performance monitor for Vaultline batches.
 * Tracks: readFile, hash, makePreview, encrypt, upload, download, decrypt, render.
 */
export const PERF_STAGES = [
  'readFile',
  'hash',
  'makePreview',
  'encrypt',
  'upload',
  'download',
  'decrypt',
  'render',
];

export class PerformanceTracker {
  constructor() {
    this.reset();
  }

  reset() {
    this.totalsMs = Object.fromEntries(PERF_STAGES.map((s) => [s, 0]));
    this.counts = Object.fromEntries(PERF_STAGES.map((s) => [s, 0]));
    this.itemsProcessed = 0;
  }

  async timeStage(stage, fn) {
    const start = performance.now();
    try {
      return await fn();
    } finally {
      this.record(stage, performance.now() - start);
    }
  }

  record(stage, durationMs) {
    if (!(stage in this.totalsMs)) return;
    this.totalsMs[stage] += Number(durationMs || 0);
    this.counts[stage] += 1;
  }

  markItemDone() {
    this.itemsProcessed += 1;
  }

  getSummary() {
    const stages = {};
    let totalMs = 0;
    let biggestBottleneck = { stage: 'none', totalMs: 0, avgMs: 0 };

    for (const s of PERF_STAGES) {
      const t = this.totalsMs[s];
      const c = this.counts[s];
      const avg = c > 0 ? t / c : 0;
      stages[s] = {
        totalMs: Number(t.toFixed(2)),
        count: c,
        avgMs: Number(avg.toFixed(2)),
      };
      totalMs += t;
      if (t > biggestBottleneck.totalMs) {
        biggestBottleneck = {
          stage: s,
          totalMs: Number(t.toFixed(2)),
          avgMs: Number(avg.toFixed(2)),
        };
      }
    }

    const avgPerPhotoMs = this.itemsProcessed > 0 ? totalMs / this.itemsProcessed : 0;
    return {
      itemsProcessed: this.itemsProcessed,
      totalMs: Number(totalMs.toFixed(2)),
      avgPerPhotoMs: Number(avgPerPhotoMs.toFixed(2)),
      biggestBottleneck,
      stages,
    };
  }

  formatPlainSummary() {
    const s = this.getSummary();
    const lines = [
      `Items measured: ${s.itemsProcessed}`,
      `Average per photo: ${s.avgPerPhotoMs} ms`,
      `Biggest bottleneck: ${s.biggestBottleneck.stage} (${s.biggestBottleneck.avgMs} ms/photo)`,
    ];
    for (const stage of PERF_STAGES) {
      const info = s.stages[stage];
      if (info.count > 0) {
        lines.push(`- ${stage}: ${info.avgMs} ms avg (${info.totalMs} ms total)`);
      }
    }
    return lines.join('\n');
  }
}

export const perfTracker = new PerformanceTracker();
