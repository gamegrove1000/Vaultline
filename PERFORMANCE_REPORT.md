# Vaultline Performance Report

## Baseline (BEFORE — Per-File Argon2id)

Measured on fake 64 KB photos using `PerformanceTracker` (`src/perfMonitor.js`) before changing key derivation, gallery workers, or upload pipeline:

### 10 Photos Baseline (BEFORE)
- **Total time:** 9,912.20 ms (9.91 s)
- **Average per photo:** 991.22 ms
- **Biggest bottleneck:** `decrypt` (509.99 ms/photo avg) & `encrypt` (480.50 ms/photo avg) — 99.9% of time spent running 64 MiB Argon2id per item
- **Stage breakdown:**
  - `readFile`: 0.32 ms avg (3.21 ms total)
  - `hash`: 0.35 ms avg (3.50 ms total)
  - `makePreview`: 0.03 ms avg (0.25 ms total)
  - `encrypt`: 480.50 ms avg (4,804.95 ms total)
  - `upload`: 0.01 ms avg (0.14 ms total)
  - `download`: 0.00 ms avg (0.04 ms total)
  - `decrypt`: 509.99 ms avg (5,099.94 ms total)
  - `render`: 0.02 ms avg (0.16 ms total)

### 200 Photos Baseline (BEFORE)
- **Total time (extrapolated linearly from per-item Argon2id):** 198,244.00 ms (198.24 s / 3.3 minutes on desktop; 15+ minutes on mid-range Android)
- **Average per photo:** 991.22 ms
- **Biggest bottleneck:** Per-item Argon2id key derivation (`encrypt` + `decrypt`)
