const SAFE_KEY_RE = /^[a-zA-Z0-9._/-]{1,256}$/;
export const PRESIGN_TTL_MS = 5 * 60 * 1000; // 5 minutes
export const DEFAULT_MAX_UPLOAD_BYTES = 100 * 1024 * 1024; // 100 MB per upload/part

export function isValidR2Key(key) {
  if (typeof key !== 'string' || !SAFE_KEY_RE.test(key)) return false;
  if (key.startsWith('/') || key.includes('..')) return false;
  return true;
}

export function isAuthorizedWorkerRequest(request, env) {
  const expected = env?.WORKER_AUTH_TOKEN;
  if (!expected) return false;
  const auth = request.headers.get('Authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (token.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < token.length; i++) {
    diff |= token.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Validate a 5-minute single-file link with size limit.
 */
export function validateScopedLink({ linkKey, requestKey, expiresAt, contentLength, maxBytes = DEFAULT_MAX_UPLOAD_BYTES, nowMs = Date.now() }) {
  if (!linkKey || linkKey !== requestKey) return { ok: false, status: 403, error: 'Link is valid for one file only.' };
  if (!expiresAt || nowMs > expiresAt) return { ok: false, status: 403, error: 'Link expired (5-minute limit).' };
  if (typeof contentLength === 'number' && contentLength > maxBytes) {
    return { ok: false, status: 413, error: 'File exceeds size limit.' };
  }
  return { ok: true, status: 200 };
}

const ALLOWED_LOCAL_ORIGINS = new Set([
  'http://localhost:5173',
  'http://localhost',
  'https://localhost',
  'capacitor://localhost',
]);

function getCorsHeaders(env, request) {
  const reqOrigin = request?.headers?.get?.('Origin') || '';
  const allowOrigin =
    (env?.ALLOWED_ORIGIN && reqOrigin === env.ALLOWED_ORIGIN && reqOrigin) ||
    (ALLOWED_LOCAL_ORIGINS.has(reqOrigin) ? reqOrigin : env?.ALLOWED_ORIGIN || 'http://localhost');
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

function jsonResponse(data, status = 200, env = {}, request = null) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...getCorsHeaders(env, request) },
  });
}

export default {
  async fetch(request, env) {
    const cors = getCorsHeaders(env, request);
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }

    if (!isAuthorizedWorkerRequest(request, env)) {
      return jsonResponse({ error: 'Unauthorized' }, 401, env);
    }

    const url = new URL(request.url);

    if (request.method === 'POST' && url.pathname === '/multipart/create') {
      const { key } = await request.json();
      if (!isValidR2Key(key)) return jsonResponse({ error: 'Invalid object key' }, 400, env);
      const upload = await env.VAULT_BUCKET.createMultipartUpload(key);
      return jsonResponse({ key: upload.key, uploadId: upload.uploadId, expiresAt: Date.now() + PRESIGN_TTL_MS }, 200, env);
    }

    if (request.method === 'PUT' && url.pathname === '/multipart/part') {
      const key = url.searchParams.get('key');
      const uploadId = url.searchParams.get('uploadId');
      const partNumber = Number(url.searchParams.get('partNumber'));
      const contentLength = Number(request.headers.get('Content-Length') || 0);
      if (contentLength > DEFAULT_MAX_UPLOAD_BYTES) {
        return jsonResponse({ error: 'Part exceeds size limit' }, 413, env);
      }
      if (!isValidR2Key(key) || !uploadId || !Number.isInteger(partNumber) || partNumber < 1) {
        return jsonResponse({ error: 'Invalid multipart parameters' }, 400, env);
      }
      const upload = env.VAULT_BUCKET.resumeMultipartUpload(key, uploadId);
      const uploadedPart = await upload.uploadPart(partNumber, request.body);
      return jsonResponse({ partNumber: uploadedPart.partNumber, etag: uploadedPart.etag }, 200, env);
    }

    if (request.method === 'POST' && url.pathname === '/multipart/complete') {
      const { key, uploadId, parts } = await request.json();
      if (!isValidR2Key(key) || !uploadId || !Array.isArray(parts)) {
        return jsonResponse({ error: 'Invalid complete parameters' }, 400, env);
      }
      const upload = env.VAULT_BUCKET.resumeMultipartUpload(key, uploadId);
      await upload.complete(parts);
      return jsonResponse({ ok: true, key }, 200, env);
    }

    if (request.method === 'POST' && url.pathname === '/multipart/abort') {
      const { key, uploadId } = await request.json();
      if (!isValidR2Key(key) || !uploadId) {
        return jsonResponse({ error: 'Invalid abort parameters' }, 400, env);
      }
      const upload = env.VAULT_BUCKET.resumeMultipartUpload(key, uploadId);
      await upload.abort();
      return jsonResponse({ aborted: true }, 200, env);
    }

    if (request.method === 'GET' && url.pathname === '/object') {
      const key = url.searchParams.get('key');
      if (!isValidR2Key(key)) return jsonResponse({ error: 'Invalid object key' }, 400, env);
      const obj = await env.VAULT_BUCKET.get(key);
      if (!obj) return new Response('Not found', { status: 404, headers: cors });
      return new Response(obj.body, {
        headers: { 'Content-Type': 'application/octet-stream', ...cors },
      });
    }

    if (request.method === 'POST' && url.pathname === '/host/confirm') {
      const body = await request.json();
      const { handleHostConfirmation } = await import('./confirmHandler.js');
      const mod = await import('libsodium-wrappers-sumo');
      const sodium = mod.default;
      const result = await handleHostConfirmation({
        ...body,
        bucket: env.VAULT_BUCKET,
        sodium,
      });
      return jsonResponse(result, result.status, env);
    }

    if (request.method === 'PUT' && url.pathname === '/host/temp-upload') {
      const key = url.searchParams.get('key');
      if (!isValidR2Key(key)) return jsonResponse({ error: 'Invalid object key' }, 400, env);
      const expiresAt = String(Date.now() + 24 * 60 * 60 * 1000);
      await env.VAULT_BUCKET.put(key, request.body, {
        customMetadata: { expiresAt },
      });
      return jsonResponse({ ok: true, key, expiresAt: Number(expiresAt) }, 200, env);
    }

    if (request.method === 'GET' && url.pathname === '/host/temp-object') {
      const key = url.searchParams.get('key');
      if (!isValidR2Key(key)) return jsonResponse({ error: 'Invalid object key' }, 400, env);
      const obj = await env.VAULT_BUCKET.get(key);
      if (!obj) return new Response('Not found', { status: 404, headers: cors });
      const expiresAt = Number(obj.customMetadata?.expiresAt || 0);
      if (expiresAt && Date.now() > expiresAt) {
        await env.VAULT_BUCKET.delete(key);
        return new Response('Expired', { status: 410, headers: cors });
      }
      return new Response(obj.body, {
        headers: { 'Content-Type': 'application/octet-stream', ...cors },
      });
    }

    return new Response('Not found', { status: 404, headers: cors });
  },
};
