/**
 * Stage-by-stage performance monitor for Subern upload & gallery batches.
 * Tracks granular upload steps (read, preview, lock, request, response)
 * as well as legacy stages (readFile, hash, makePreview, encrypt, upload, download, decrypt, render).
 */
export const UPLOAD_PERF_STEPS = [
  'read',
  'preview',
  'lock',
  'request',
  'response',
];

export const PERF_STAGES = [
  ...UPLOAD_PERF_STEPS,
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
    this.maxMs = Object.fromEntries(PERF_STAGES.map((s) => [s, 0]));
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
    const ms = Number(durationMs || 0);
    this.totalsMs[stage] += ms;
    this.counts[stage] += 1;
    if (ms > this.maxMs[stage]) this.maxMs[stage] = ms;
  }

  markItemDone() {
    this.itemsProcessed += 1;
  }

  getUploadStepSummary() {
    const out = {};
    for (const step of UPLOAD_PERF_STEPS) {
      const t = this.totalsMs[step];
      const c = this.counts[step];
      out[step] = {
        totalMs: Number(t.toFixed(2)),
        count: c,
        avgMs: Number((c > 0 ? t / c : 0).toFixed(2)),
        maxMs: Number(this.maxMs[step].toFixed(2)),
      };
    }
    return out;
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
        maxMs: Number(this.maxMs[s].toFixed(2)),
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
      uploadSteps: this.getUploadStepSummary(),
      stages,
    };
  }

  formatPlainSummary() {
    const s = this.getSummary();
    const lines = [
      `Items measured: ${s.itemsProcessed}`,
      `Average per photo: ${s.avgPerPhotoMs} ms`,
      `Biggest bottleneck: ${s.biggestBottleneck.stage} (${s.biggestBottleneck.avgMs} ms/photo)`,
      'Upload steps (read / preview / lock / request / response):',
    ];
    for (const step of UPLOAD_PERF_STEPS) {
      const info = s.stages[step];
      lines.push(`- ${step}: ${info.avgMs} ms avg (max ${info.maxMs} ms, n=${info.count})`);
    }
    const otherStages = PERF_STAGES.filter((st) => !UPLOAD_PERF_STEPS.includes(st));
    for (const stage of otherStages) {
      const info = s.stages[stage];
      if (info.count > 0) {
        lines.push(`- ${stage}: ${info.avgMs} ms avg (${info.totalMs} ms total)`);
      }
    }
    return lines.join('\n');
  }
}

export const perfTracker = new PerformanceTracker();
