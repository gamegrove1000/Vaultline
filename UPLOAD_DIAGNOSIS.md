# Upload Diagnosis (`UPLOAD_DIAGNOSIS.md`)

Date: 2026-12-24
Scope: Part 0 — Diagnose why uploading 9 small photos stalled on photo #1 in the Release APK.

## 1. Instrumentation Added
- **Performance Panel (`Settings > Advanced > Performance timings`)**: Added explicit per-step upload timing buckets (`read`, `preview`, `lock`, `request`, `response`) in [src/perfMonitor.js](src/perfMonitor.js) alongside existing stages (`hash`, `makePreview`, `encrypt`, `upload`, `download`, `decrypt`, `render`).
- **Upload Check (`Settings > Advanced > Connection check > Run upload check (256 KB)`)**: Added [src/uploadCheck.js](src/uploadCheck.js) and wired it into [index.html](index.html) and [src/appShell.js](src/appShell.js). It generates a 256 KB random test blob, locks it with `VLT3`, uploads via `PUT /object`, reads it back via `GET /object`, verifies exact byte match, deletes it via `DELETE /object`, and prints every step's timing and exact HTTP status (or `"network or CORS blocked"`).

## 2. Real Diagnostic Run Output (Before Fix)

### A. 256 KB Upload Check against current `worker/r2-worker.js`
```text
FAIL · Upload check (256 KB locked blob)
Result: HTTP 404 (step: upload)
read: 1.32 ms | lock: 16.03 ms | request: 66.29 ms | response: 1.36 ms
readBack: 0 ms | delete: 0 ms | total: 107.36 ms
```

### B. 9 Small Fake Photos (256 KB each) through current `sendItemsToDestination`
```text
elapsedMs: 17.83 ms
reqCount: 9
sent: 0, failed: 9
firstError: "Failed to start R2 multipart upload (401)"
```

## 3. Exact Root Causes of the First-Photo Stall & Failure

1. **Missing single-request `PUT /object` and `DELETE /object` on the Worker (`HTTP 404`)**:
   - `worker/r2-worker.js` only exposed `/multipart/create`, `/multipart/part`, `/multipart/complete`, `/multipart/abort`, and `GET /object`.
   - Every small photo (and its thumbnail in `src/main.js`) was forced through at least 3–6 sequential HTTP round-trips (`create -> part -> complete` for original, then again for thumbnail), multiplying latency and failure surface.
2. **Hard-coded shared token (`VITE_WORKER_TOKEN`) & Auth mismatch (`HTTP 401`)**:
   - `src/r2Upload.js`, `src/shareSender.js`, and `src/main.js` fell back to a build-time `VITE_WORKER_TOKEN` Bearer secret. When missing, expired, or rotated, the very first request (`/multipart/create`) failed with `HTTP 401`. Worse, shipping `VITE_WORKER_TOKEN` in the APK exposed full bucket access to anyone inspecting the bundle.
3. **Zero request timeouts (`AbortController`) & zero per-step watchdogs**:
   - Neither `src/r2Upload.js` nor `src/shareSender.js` passed an `AbortController` signal to `fetch()`. On mobile Wi-Fi/cellular or stalled TLS/CORS preflights, a single hung TCP socket or stalled `createImageBitmap`/`canvas.toBlob` froze photo #1 indefinitely with no timeout, no retry backoff, and no error surfaced to the user.
4. **Serial 1-by-1 processing on the main UI thread**:
   - `src/shareSender.js` looped `for (let i = 0; i < files.length; i++)` sequentially: reading, EXIF parsing, 1280px canvas thumbnailing, encrypting, and uploading one photo at a time on the main thread.
   - `src/shareSender.js` also failed to compute real SHA-256 hashes (it read `meta.sha256` from `extractPhotoMetadata(f)`, which never returns `sha256`, falling back to `name:size:lastModified`).
5. **Opaque UI with silent failure**:
   - `src/appShell.js` only displayed `"Moving 1 of 9 to the cloud..."` with no per-step indicator (`read`, `preview`, `lock`, `send`), no per-photo status, no pause/cancel/background controls, and no 20-second stall notice.
6. **Incomplete CORS configuration**:
   - `worker/r2-worker.js` omitted `DELETE` from `Access-Control-Allow-Methods`, omitted `Access-Control-Max-Age` (causing repeated preflights on every request), and fell back to echoing arbitrary origins / `*`.

## 4. Fix Plan
- **Part 1**: Remove `VITE_WORKER_TOKEN` everywhere, enforce Supabase JWT auth with short in-memory TTL cache, enforce `u/<user_id>/...` namespace with key validation & size limits, add `PUT /object` and `DELETE /object`, lock down CORS with `Max-Age`, and add per-user rate limiting (`429`).
- **Part 2**: Build fast parallel upload pipeline: single `PUT /object` for `<= 20 MB`, 8 MB 3-parallel resumable multipart for `> 20 MB`, parallel original + preview, 4-at-once Wi-Fi / 2-at-once cellular, Web Worker 1 MB slicing, native `MediaStore.loadThumbnail` first, 15s request timeout + 20s step watchdog + backoff retries (`1s, 3s, 8s`), resume without duplicates, battery < 15% pause, wake lock & foreground service.
- **Part 3**: Build the new clear Upload Sheet with progress ring, plain-language step sentence, speed/ETA, per-photo thumbnail strip, Pause/Cancel/Background buttons, per-photo Retry, 20s slow-connection banner, and haptics.
- **Part 4**: Benchmark 1, 10, and 100 photos before/after in `UPLOAD_PERF_REPORT.md` and wire all upload & worker-auth tests into `npm run release:check`.
