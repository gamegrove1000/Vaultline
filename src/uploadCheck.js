import sodium from 'libsodium-wrappers-sumo';
import { encryptImageFile, wipeSessionKey } from './crypto.js';
import { perfTracker } from './perfMonitor.js';

export const UPLOAD_CHECK_BYTES = 256 * 1024; // 256 KB

function classifyFetchError(err, timeoutMs) {
  if (!err) return 'network or CORS blocked';
  if (err.name === 'AbortError' || /timed out|abort/i.test(String(err.message || ''))) {
    return `timed out after ${Math.round(timeoutMs / 1000)}s`;
  }
  return 'network or CORS blocked';
}

async function fetchWithTimeout(fetchFn, url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchFn(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Settings > Advanced > Connection check > Upload check:
 * 1. Creates a 256 KB random test blob
 * 2. Locks (VLT3-encrypts) it locally
 * 3. Uploads via PUT /object through the worker
 * 4. Reads it back via GET /object and verifies byte-for-byte match
 * 5. Deletes it via DELETE /object
 * Reports per-step timings and exact HTTP status or "network or CORS blocked".
 */
export async function runUploadCheck({
  workerUrl,
  accessToken,
  userId,
  accountKey = null,
  fetchFn = fetch,
  timeoutMs = 15000,
}) {
  const timings = {
    read: 0,
    preview: 0,
    lock: 0,
    request: 0,
    response: 0,
    readBack: 0,
    delete: 0,
    total: 0,
  };
  const startedAt = performance.now();
  const baseUrl = String(workerUrl || '').replace(/\/$/, '');

  if (!baseUrl) {
    return {
      ok: false,
      step: 'config',
      status: null,
      result: 'Worker URL is not configured',
      timings,
    };
  }
  if (!accessToken || !userId) {
    return {
      ok: false,
      step: 'auth',
      status: 401,
      result: 'HTTP 401 (sign in first)',
      timings,
    };
  }

  let ephemeralKey = null;
  try {
    await sodium.ready;
    const tRead0 = performance.now();
    const rawBytes = new Uint8Array(UPLOAD_CHECK_BYTES);
    // crypto.getRandomValues has a 65536-byte limit per call in browsers
    for (let off = 0; off < rawBytes.length; off += 65536) {
      const slice = rawBytes.subarray(off, Math.min(off + 65536, rawBytes.length));
      crypto.getRandomValues(slice);
    }
    const testFile = new File([rawBytes], 'upload-check-256kb.bin', { type: 'application/octet-stream' });
    timings.read = Number((performance.now() - tRead0).toFixed(2));
    perfTracker.record('read', timings.read);

    const keyToUse = accountKey instanceof Uint8Array && accountKey.length === 32
      ? accountKey
      : (ephemeralKey = sodium.randombytes_buf(32));

    const tLock0 = performance.now();
    const { encryptedBlob } = await encryptImageFile(testFile, null, { accountKey: keyToUse });
    const lockedBytes = new Uint8Array(await encryptedBlob.arrayBuffer());
    timings.lock = Number((performance.now() - tLock0).toFixed(2));
    perfTracker.record('lock', timings.lock);

    const key = `u/${userId}/_diag/check-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.vlt3`;
    const authHeaders = { Authorization: `Bearer ${accessToken}` };

    // 1. PUT /object
    const tReq0 = performance.now();
    let putRes;
    try {
      putRes = await fetchWithTimeout(
        fetchFn,
        `${baseUrl}/object?key=${encodeURIComponent(key)}`,
        {
          method: 'PUT',
          headers: { ...authHeaders, 'Content-Type': 'application/octet-stream' },
          body: lockedBytes,
        },
        timeoutMs
      );
    } catch (err) {
      timings.request = Number((performance.now() - tReq0).toFixed(2));
      timings.total = Number((performance.now() - startedAt).toFixed(2));
      perfTracker.record('request', timings.request);
      return {
        ok: false,
        step: 'upload',
        status: null,
        result: classifyFetchError(err, timeoutMs),
        timings,
      };
    }
    timings.request = Number((performance.now() - tReq0).toFixed(2));
    perfTracker.record('request', timings.request);

    const tResp0 = performance.now();
    await putRes.text().catch(() => '');
    timings.response = Number((performance.now() - tResp0).toFixed(2));
    perfTracker.record('response', timings.response);

    if (!putRes.ok) {
      timings.total = Number((performance.now() - startedAt).toFixed(2));
      return {
        ok: false,
        step: 'upload',
        status: putRes.status,
        result: `HTTP ${putRes.status}`,
        timings,
      };
    }

    // 2. GET /object and verify bytes match
    const tGet0 = performance.now();
    let getRes;
    try {
      getRes = await fetchWithTimeout(
        fetchFn,
        `${baseUrl}/object?key=${encodeURIComponent(key)}`,
        { method: 'GET', headers: authHeaders },
        timeoutMs
      );
    } catch (err) {
      timings.readBack = Number((performance.now() - tGet0).toFixed(2));
      timings.total = Number((performance.now() - startedAt).toFixed(2));
      return {
        ok: false,
        step: 'readBack',
        status: null,
        result: classifyFetchError(err, timeoutMs),
        timings,
      };
    }
    if (!getRes.ok) {
      timings.readBack = Number((performance.now() - tGet0).toFixed(2));
      timings.total = Number((performance.now() - startedAt).toFixed(2));
      return {
        ok: false,
        step: 'readBack',
        status: getRes.status,
        result: `HTTP ${getRes.status}`,
        timings,
      };
    }
    const readBytes = new Uint8Array(await getRes.arrayBuffer());
    timings.readBack = Number((performance.now() - tGet0).toFixed(2));

    let bytesMatch = readBytes.length === lockedBytes.length;
    if (bytesMatch) {
      for (let i = 0; i < readBytes.length; i += 1) {
        if (readBytes[i] !== lockedBytes[i]) {
          bytesMatch = false;
          break;
        }
      }
    }

    // 3. DELETE /object
    const tDel0 = performance.now();
    let delStatus = null;
    try {
      const delRes = await fetchWithTimeout(
        fetchFn,
        `${baseUrl}/object?key=${encodeURIComponent(key)}`,
        { method: 'DELETE', headers: authHeaders },
        timeoutMs
      );
      delStatus = delRes.status;
    } catch (err) {
      timings.delete = Number((performance.now() - tDel0).toFixed(2));
      timings.total = Number((performance.now() - startedAt).toFixed(2));
      return {
        ok: false,
        step: 'delete',
        status: null,
        result: classifyFetchError(err, timeoutMs),
        timings,
      };
    }
    timings.delete = Number((performance.now() - tDel0).toFixed(2));
    timings.total = Number((performance.now() - startedAt).toFixed(2));

    if (!bytesMatch) {
      return {
        ok: false,
        step: 'verify',
        status: 200,
        result: 'Downloaded bytes did not match uploaded blob',
        timings,
      };
    }

    const ok = delStatus >= 200 && delStatus < 300;
    return {
      ok,
      step: ok ? 'done' : 'delete',
      status: delStatus,
      result: ok ? `HTTP ${putRes.status} (verified & deleted)` : `HTTP ${delStatus} on delete`,
      bytesUploaded: lockedBytes.length,
      timings,
    };
  } finally {
    if (ephemeralKey) wipeSessionKey(ephemeralKey);
  }
}

export function formatUploadCheckResult(res) {
  if (!res) return 'Upload check did not run.';
  const t = res.timings || {};
  return [
    `${res.ok ? 'PASS' : 'FAIL'} · Upload check (256 KB locked blob)`,
    `Result: ${res.result} (step: ${res.step})`,
    `read: ${t.read ?? 0} ms | lock: ${t.lock ?? 0} ms | request: ${t.request ?? 0} ms | response: ${t.response ?? 0} ms`,
    `readBack: ${t.readBack ?? 0} ms | delete: ${t.delete ?? 0} ms | total: ${t.total ?? 0} ms`,
  ].join('\n');
}
