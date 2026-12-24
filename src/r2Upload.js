import { encryptFileStream } from './crypto.js';
import { perfTracker } from './perfMonitor.js';

export const SINGLE_PUT_MAX_BYTES = 20 * 1024 * 1024; // <= 20 MB uses ONE PUT /object request
export const MULTIPART_PART_BYTES = 8 * 1024 * 1024; // 8 MB multipart parts for > 20 MB
export const MULTIPART_CONCURRENCY = 3; // 3 parts uploaded in parallel
export const SMALL_REQUEST_TIMEOUT_MS = 15 * 1000; // 15s timeout for small files
export const LARGE_PART_TIMEOUT_MS = 20 * 1000; // 20s progress-based timeout per part
const R2_MIN_PART_SIZE = 5 * 1024 * 1024;

function concatChunks(chunks, totalLength) {
  const out = new Uint8Array(totalLength);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

async function fetchWithTimeout(fetchFn, url, init, timeoutMs, outerSignal = null) {
  const controller = new AbortController();
  let timedOut = false;
  const onOuterAbort = () => controller.abort();
  if (outerSignal?.aborted) {
    const err = new Error('Upload cancelled');
    err.name = 'AbortError';
    throw err;
  }
  outerSignal?.addEventListener?.('abort', onOuterAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    return await fetchFn(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (timedOut) {
      const te = new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s`);
      te.name = 'TimeoutError';
      te.isTimeout = true;
      throw te;
    }
    if (outerSignal?.aborted) {
      const ce = new Error('Upload cancelled');
      ce.name = 'AbortError';
      throw ce;
    }
    throw err;
  } finally {
    clearTimeout(timer);
    outerSignal?.removeEventListener?.('abort', onOuterAbort);
  }
}

/**
 * Fast, resilient upload of an already-locked VLT3 Blob to the Subern Storage Worker:
 * - <= 20 MB: ONE request (`PUT /object?key=...`) with 15s AbortController timeout
 * - > 20 MB: Resumable multipart with 8 MB parts, 3 parts in parallel, progress-based timeouts,
 *   and automatic `/multipart/abort` on cancel.
 */
export async function uploadLockedBlobToR2({
  blob,
  workerUrl,
  accessToken,
  objectKey,
  resumeState = null,
  signal = null,
  onProgress = null,
  onResumeState = null,
  fetchFn = fetch,
  smallTimeoutMs = SMALL_REQUEST_TIMEOUT_MS,
  largePartTimeoutMs = LARGE_PART_TIMEOUT_MS,
  singlePutMaxBytes = SINGLE_PUT_MAX_BYTES,
  partSizeBytes = MULTIPART_PART_BYTES,
  partConcurrency = MULTIPART_CONCURRENCY,
}) {
  const baseUrl = String(workerUrl || '').replace(/\/$/, '');
  if (!baseUrl) throw new Error('Cloud storage URL is not configured.');
  const authHeaders = accessToken ? { Authorization: `Bearer ${accessToken}` } : {};
  const totalBytes = Number(blob?.size || 0);

  // Path 1: Single-request PUT /object for locked files <= 20 MB
  if (totalBytes <= singlePutMaxBytes) {
    const tReq = performance.now();
    const res = await fetchWithTimeout(
      fetchFn,
      `${baseUrl}/object?key=${encodeURIComponent(objectKey)}`,
      {
        method: 'PUT',
        headers: { ...authHeaders, 'Content-Type': 'application/octet-stream' },
        body: blob,
      },
      smallTimeoutMs,
      signal
    );
    const reqMs = performance.now() - tReq;
    perfTracker.record('request', reqMs);

    const tResp = performance.now();
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      perfTracker.record('response', performance.now() - tResp);
      const err = new Error(`Upload failed (HTTP ${res.status})${txt ? `: ${txt.slice(0, 120)}` : ''}`);
      err.status = res.status;
      throw err;
    }
    await res.json().catch(() => ({}));
    const respMs = performance.now() - tResp;
    perfTracker.record('response', respMs);
    onProgress?.({ bytesSent: totalBytes, totalBytes, mode: 'single' });
    return {
      objectKey,
      mode: 'single',
      partsCount: 1,
      encryptedSize: totalBytes,
      requestMs: reqMs,
      responseMs: respMs,
    };
  }

  // Path 2: Resumable multipart with 8 MB parts, 3 concurrent parts, abort on cancel
  const totalParts = Math.ceil(totalBytes / partSizeBytes);
  let uploadId = resumeState?.uploadId || null;
  const completedMap = new Map();
  if (Array.isArray(resumeState?.parts)) {
    for (const p of resumeState.parts) {
      completedMap.set(p.partNumber, p.etag);
    }
  }

  if (!uploadId) {
    const tCreate = performance.now();
    const createRes = await fetchWithTimeout(
      fetchFn,
      `${baseUrl}/multipart/create`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({ key: objectKey }),
      },
      smallTimeoutMs,
      signal
    );
    perfTracker.record('request', performance.now() - tCreate);
    if (!createRes.ok) {
      const err = new Error(`Could not start large upload (HTTP ${createRes.status})`);
      err.status = createRes.status;
      throw err;
    }
    const created = await createRes.json();
    uploadId = created.uploadId;
    onResumeState?.({ uploadId, parts: [] });
  }

  let bytesSent = completedMap.size * partSizeBytes;
  const partQueue = [];
  for (let pn = 1; pn <= totalParts; pn += 1) {
    if (!completedMap.has(pn)) partQueue.push(pn);
  }

  let nextIdx = 0;
  let failedErr = null;

  async function runPartWorker() {
    while (nextIdx < partQueue.length && !failedErr) {
      if (signal?.aborted) {
        const ce = new Error('Upload cancelled');
        ce.name = 'AbortError';
        failedErr = ce;
        return;
      }
      const partNumber = partQueue[nextIdx++];
      const start = (partNumber - 1) * partSizeBytes;
      const end = Math.min(start + partSizeBytes, totalBytes);
      const partSlice = blob.slice(start, end);

      try {
        const tPart = performance.now();
        const res = await fetchWithTimeout(
          fetchFn,
          `${baseUrl}/multipart/part?key=${encodeURIComponent(objectKey)}&uploadId=${encodeURIComponent(uploadId)}&partNumber=${partNumber}`,
          {
            method: 'PUT',
            headers: { ...authHeaders, 'Content-Type': 'application/octet-stream' },
            body: partSlice,
          },
          largePartTimeoutMs,
          signal
        );
        perfTracker.record('request', performance.now() - tPart);
        if (!res.ok) {
          const err = new Error(`Part ${partNumber} failed (HTTP ${res.status})`);
          err.status = res.status;
          throw err;
        }
        const tResp = performance.now();
        const info = await res.json();
        perfTracker.record('response', performance.now() - tResp);

        completedMap.set(partNumber, info.etag);
        bytesSent = Math.min(totalBytes, bytesSent + (end - start));
        const partsList = [...completedMap.entries()]
          .sort((a, b) => a[0] - b[0])
          .map(([pn, etag]) => ({ partNumber: pn, etag }));
        onResumeState?.({ uploadId, parts: partsList });
        onProgress?.({ bytesSent, totalBytes, mode: 'multipart', partNumber, totalParts });
      } catch (err) {
        failedErr = err;
        return;
      }
    }
  }

  try {
    const workers = Array.from({ length: Math.min(partConcurrency, Math.max(1, partQueue.length)) }, () =>
      runPartWorker()
    );
    await Promise.all(workers);
    if (failedErr) throw failedErr;

    const sortedParts = [...completedMap.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([partNumber, etag]) => ({ partNumber, etag }));

    const tComp = performance.now();
    const completeRes = await fetchWithTimeout(
      fetchFn,
      `${baseUrl}/multipart/complete`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({ key: objectKey, uploadId, parts: sortedParts }),
      },
      smallTimeoutMs,
      signal
    );
    perfTracker.record('request', performance.now() - tComp);
    if (!completeRes.ok) {
      const err = new Error(`Could not finish large upload (HTTP ${completeRes.status})`);
      err.status = completeRes.status;
      throw err;
    }
    const tCompResp = performance.now();
    await completeRes.json().catch(() => ({}));
    perfTracker.record('response', performance.now() - tCompResp);

    return {
      objectKey,
      mode: 'multipart',
      partsCount: sortedParts.length,
      encryptedSize: totalBytes,
    };
  } catch (err) {
    // Only abort multipart upload on explicit cancellation (so transient failures stay resumable!)
    if (err?.name === 'AbortError' || signal?.aborted) {
      await fetchFn(`${baseUrl}/multipart/abort`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({ key: objectKey, uploadId }),
      }).catch(() => {});
    }
    throw err;
  }
}

/**
 * Legacy streaming multipart upload helper (preserved for backward compatibility with existing tests).
 * Uses user's Supabase accessToken (never a hard-coded shared token).
 */
export async function uploadEncryptedStreamToR2({
  file,
  password,
  prederived = null,
  workerUrl,
  accessToken = '',
  workerToken = '',
  objectKey,
  fetchFn = fetch,
  timeoutMs = SMALL_REQUEST_TIMEOUT_MS,
  signal = null,
}) {
  const baseUrl = workerUrl.replace(/\/$/, '');
  const bearer = accessToken || workerToken || '';
  const authHeaders = bearer ? { Authorization: `Bearer ${bearer}` } : {};

  const createRes = await fetchWithTimeout(
    fetchFn,
    `${baseUrl}/multipart/create`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders },
      body: JSON.stringify({ key: objectKey }),
    },
    timeoutMs,
    signal
  );
  if (!createRes.ok) {
    throw new Error(`Failed to start R2 multipart upload (${createRes.status})`);
  }
  const { uploadId } = await createRes.json();

  const uploadedParts = [];
  let partNumber = 1;
  let buffered = [];
  let bufferedSize = 0;

  async function flushPart(bytes) {
    const res = await fetchWithTimeout(
      fetchFn,
      `${baseUrl}/multipart/part?key=${encodeURIComponent(objectKey)}&uploadId=${encodeURIComponent(uploadId)}&partNumber=${partNumber}`,
      {
        method: 'PUT',
        headers: authHeaders,
        body: bytes,
      },
      LARGE_PART_TIMEOUT_MS,
      signal
    );
    if (!res.ok) {
      throw new Error(`Part ${partNumber} upload failed (${res.status})`);
    }
    const partInfo = await res.json();
    uploadedParts.push({ partNumber, etag: partInfo.etag });
    partNumber++;
  }

  try {
    const result = await encryptFileStream(file, password, prederived, async (chunk) => {
      buffered.push(chunk);
      bufferedSize += chunk.length;

      if (bufferedSize >= R2_MIN_PART_SIZE) {
        const partBytes = concatChunks(buffered, bufferedSize);
        buffered = [];
        bufferedSize = 0;
        await flushPart(partBytes);
      }
    });

    if (bufferedSize > 0) {
      const lastPartBytes = concatChunks(buffered, bufferedSize);
      buffered = [];
      bufferedSize = 0;
      await flushPart(lastPartBytes);
    }

    const completeRes = await fetchWithTimeout(
      fetchFn,
      `${baseUrl}/multipart/complete`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({ key: objectKey, uploadId, parts: uploadedParts }),
      },
      timeoutMs,
      signal
    );
    if (!completeRes.ok) {
      throw new Error(`Failed to complete R2 multipart upload (${completeRes.status})`);
    }

    return {
      objectKey,
      partsCount: uploadedParts.length,
      originalSize: result.originalSize,
      encryptedSize: result.encryptedSize,
    };
  } catch (err) {
    await fetchFn(`${baseUrl}/multipart/abort`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders },
      body: JSON.stringify({ key: objectKey, uploadId }),
    }).catch(() => {});
    throw err;
  }
}
