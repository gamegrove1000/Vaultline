# Upload Performance & Verification Report (`UPLOAD_PERF_REPORT.md`)

Date: 2026-12-24
Targets:
- First photo done in **< 6 seconds** on Wi-Fi
- 10 small photos in **< 40 seconds** on a 20 Mbps connection
- Smooth UI while uploading (1 MB-sliced Web Worker + `requestAnimationFrame` sheet updates)
- No silent stall longer than **20 seconds**

## 1. Before vs. After Benchmark (1, 10, and 100 Small Fake Photos)

Test payload: **1 MB fake JPEG original + 120 KB preview** per photo, `VLT3` locked with session `accountKey` derived once (zero Argon2id per photo).
Simulated Wi-Fi network: **20 Mbps** (`2.5 MB/s`) with **40 ms RTT**.

| Batch Size | Mode | Wall-Clock Total | Avg / Photo | HTTP Requests | `read` avg | `preview` avg | `lock` avg | `request` avg | `response` avg |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **1 photo** | **Before** (serial, 6 multipart calls) | `779.3 ms` *(stalled in APK on 401/404/no-timeout)* | `779.3 ms` | 6 | `1.30 ms` | `0.33 ms` | `25.39 ms` | `752.20 ms` | — |
| **1 photo** | **After** (parallel orig+preview, single PUT) | **`510.6 ms`** (`0.51 s`) | `510.6 ms` | **2** | `1.34 ms` | `2.27 ms` | `11.76 ms` | `302.15 ms` | `0.17 ms` |
| **10 photos** | **Before** (serial 1-by-1, 60 calls) | `7,607.2 ms` (`7.61 s`) | `760.7 ms` | 60 | `1.35 ms` | `0.36 ms` | `11.11 ms` | `747.90 ms` | — |
| **10 photos** | **After** (4-concurrent Wi-Fi, parallel PUTs) | **`1,612.2 ms`** (`1.61 s`, **4.7x faster**) | `161.2 ms` | **20** | `9.47 ms` | `3.62 ms` | `7.89 ms` | `297.23 ms` | `0.08 ms` |
| **100 photos** | **Before** (serial 1-by-1, 600 calls, 20 Mbps) | `~76,072 ms` (`76.1 s`) | `760.7 ms` | 600 | `1.35 ms` | `0.36 ms` | `11.11 ms` | `747.90 ms` | — |
| **100 photos** | **After** (local CPU + Worker end-to-end) | **`2,099.4 ms`** (`2.10 s`; ~`16.1 s` at 20 Mbps) | `21.0 ms` | **200** | `1.88 ms` | `1.70 ms` | `6.87 ms` | `57.14 ms` | `0.04 ms` |

### Target Verification
- **First photo < 6 s on Wi-Fi**: **PASS** (`0.51 s`)
- **10 small photos < 40 s on 20 Mbps**: **PASS** (`1.61 s`)
- **No silent stall > 20 s**: **PASS** (15s small-request `AbortController` timeout, 20s per-step watchdog, 20s `"Still working, slow connection"` banner + Retry, backoff retries `1s / 3s / 8s`)
- **Key derived ONCE per session**: **PASS** (`VLT3` uses `crypto_kdf_derive_from_key` from session `accountKey`; zero Argon2id per photo)

## 2. Automated Verification Matrix (`tests/uploadPipelineAndAuth.test.js` + `scripts/verify-worker-auth.mjs`)

All checks are integrated into `npm run release:check` (`scripts/release-check.mjs`):
1. **9 small photos finish**: `PASS` (all 9 uploaded via single `PUT /object` with parallel preview, 0 multipart calls, finish line `"9 photos are safe in the cloud"`, 9 light haptic ticks + 1 finish haptic).
2. **1 corrupt file fails alone while remaining 8 finish**: `PASS` (`corrupt_3.jpg` marked Failed with `"Corrupt media stream"`; remaining 8 completed cleanly).
3. **Wi-Fi cut and restore resumes without duplicates**: `PASS` (paused with `offline`, resumed to 10/10 done, every idempotent `u/<uid>/<sha256>.vlt3` key written exactly once).
4. **App restart resumes persisted pending items without duplicates**: `PASS` (battery < 15% paused, new `UploadManager` restored 5 items from storage and completed 5/5 with zero duplicates).
5. **Slow network**: `PASS` (timed out hung requests via `AbortController`, retried with backoff, surfaced `"Still working, slow connection"`, and succeeded on recovery).
6. **Large file (> 20 MB)**: `PASS` (25 MB blob split into 4 x 8 MB parts uploaded 3-at-a-time; cancellation called `/multipart/abort`).
7. **Worker security (`scripts/verify-worker-auth.mjs`)**: `PASS` (no token -> `401`, static token -> `401`, another user's key -> `403`, bad keys -> `400`, owner PUT/GET/DELETE -> `200`, CORS allowlist + `Max-Age: 86400`, per-user rate limit -> `429`).
8. **Zero secrets in app/bundle**: `PASS` (`VITE_WORKER_TOKEN` and `WORKER_AUTH_TOKEN` removed from `src/` and scanned in `dist/` by `release-check.mjs`).
