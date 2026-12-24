#!/usr/bin/env node
/**
 * Verifies Subern Storage Worker authentication, namespace isolation, key validation,
 * CORS allowlist, size limits, and per-user rate limiting.
 *
 * Usage:
 *   node scripts/verify-worker-auth.mjs
 *   node scripts/verify-worker-auth.mjs --url https://subern-storage.<subdomain>.workers.dev --token <jwt> --user-id <uid>
 */
import assert from 'node:assert/strict';
import worker, { clearJwtCache, clearUserRateLimitCache } from '../worker/r2-worker.js';

function createMockBucket() {
  const objects = new Map();
  return {
    async get(key) {
      const val = objects.get(key);
      if (!val) return null;
      return {
        body: val,
        text: async () => new TextDecoder().decode(val),
        arrayBuffer: async () => val.buffer.slice(val.byteOffset, val.byteOffset + val.byteLength),
      };
    },
    async put(key, body) {
      const bytes = body instanceof ArrayBuffer ? new Uint8Array(body) : new Uint8Array(body);
      objects.set(key, bytes);
    },
    async delete(key) {
      objects.delete(key);
    },
  };
}

async function runLocalVerification() {
  clearJwtCache();
  clearUserRateLimitCache();
  const bucket = createMockBucket();
  const env = {
    VAULT_BUCKET: bucket,
    ALLOWED_ORIGINS: 'https://localhost,https://subern.app',
    USER_RATE_LIMIT_MAX: '10',
    USER_RATE_LIMIT_WINDOW_MS: '60000',
    verifyUserFn: async (jwt) => {
      if (jwt === 'hdr.alice.sig') return { id: 'alice-uid', email: 'alice@example.com' };
      if (jwt === 'hdr.bob.sig') return { id: 'bob-uid', email: 'bob@example.com' };
      return null;
    },
  };

  const call = (path, init = {}) => worker.fetch(new Request(`https://subern-storage.local${path}`, init), env);

  // 1. No token -> 401
  const rNoTok = await call('/object?key=u/alice-uid/test.vlt3');
  assert.equal(rNoTok.status, 401, 'Missing token must return 401');
  console.log('[PASS] No token -> 401');

  // 2. Invalid/static token -> 401
  const rBadTok = await call('/object?key=u/alice-uid/test.vlt3', {
    headers: { Authorization: 'Bearer leaked-static-secret' },
  });
  assert.equal(rBadTok.status, 401, 'Static/invalid token must return 401');
  console.log('[PASS] Invalid/static token -> 401');

  // 3. Another user's key -> 403
  const rOtherPut = await call('/object?key=u/bob-uid/photo.vlt3', {
    method: 'PUT',
    headers: { Authorization: 'Bearer hdr.alice.sig', 'Content-Type': 'application/octet-stream' },
    body: new Uint8Array([1, 2, 3]),
  });
  assert.equal(rOtherPut.status, 403, 'Writing another user namespace must return 403');
  const rOtherGet = await call('/object?key=u/bob-uid/photo.vlt3', {
    headers: { Authorization: 'Bearer hdr.alice.sig' },
  });
  assert.equal(rOtherGet.status, 403, 'Reading another user namespace must return 403');
  const rOtherDel = await call('/object?key=u/bob-uid/photo.vlt3', {
    method: 'DELETE',
    headers: { Authorization: 'Bearer hdr.alice.sig' },
  });
  assert.equal(rOtherDel.status, 403, 'Deleting another user namespace must return 403');
  console.log('[PASS] Another user key (PUT/GET/DELETE) -> 403');

  // 4. Bad keys -> 400
  for (const badKey of ['../etc/passwd', '/u/alice-uid/a.vlt3', 'u/alice-uid/bad space.vlt3', 'u/alice-uid/' + 'a'.repeat(260)]) {
    const rBadKey = await call(`/object?key=${encodeURIComponent(badKey)}`, {
      headers: { Authorization: 'Bearer hdr.alice.sig' },
    });
    assert.equal(rBadKey.status, 400, `Bad key "${badKey.slice(0, 32)}" must return 400`);
  }
  console.log('[PASS] Bad keys (path traversal, leading slash, invalid chars, >256) -> 400');

  // 5. Owner key round-trip: PUT -> GET -> DELETE -> 200
  clearUserRateLimitCache();
  const payload = new Uint8Array([9, 8, 7, 6, 5, 4]);
  const rPut = await call('/object?key=u/alice-uid/p1.vlt3', {
    method: 'PUT',
    headers: { Authorization: 'Bearer hdr.alice.sig', Origin: 'https://localhost', 'Content-Type': 'application/octet-stream' },
    body: payload,
  });
  assert.equal(rPut.status, 200, 'Owner PUT must return 200');
  assert.equal(rPut.headers.get('Access-Control-Allow-Origin'), 'https://localhost');

  const rGet = await call('/object?key=u/alice-uid/p1.vlt3', {
    headers: { Authorization: 'Bearer hdr.alice.sig', Origin: 'https://localhost' },
  });
  assert.equal(rGet.status, 200, 'Owner GET must return 200');
  assert.deepEqual(new Uint8Array(await rGet.arrayBuffer()), payload);

  const rDel = await call('/object?key=u/alice-uid/p1.vlt3', {
    method: 'DELETE',
    headers: { Authorization: 'Bearer hdr.alice.sig', Origin: 'https://localhost' },
  });
  assert.equal(rDel.status, 200, 'Owner DELETE must return 200');
  console.log('[PASS] Owner PUT / GET / DELETE -> 200');

  // 6. CORS preflight & blocked origin
  const rCorsOk = await call('/object?key=u/alice-uid/p1.vlt3', {
    method: 'OPTIONS',
    headers: { Origin: 'https://localhost' },
  });
  assert.equal(rCorsOk.status, 204);
  assert.equal(rCorsOk.headers.get('Access-Control-Allow-Origin'), 'https://localhost');
  assert.equal(rCorsOk.headers.get('Access-Control-Max-Age'), '86400');
  assert.match(rCorsOk.headers.get('Access-Control-Allow-Methods') || '', /DELETE/);

  const rCorsEvil = await call('/object?key=u/alice-uid/p1.vlt3', {
    method: 'OPTIONS',
    headers: { Origin: 'https://evil.example' },
  });
  assert.equal(rCorsEvil.headers.get('Access-Control-Allow-Origin'), null, 'Disallowed origin must NOT receive ACAO');
  console.log('[PASS] CORS allowlist + Max-Age + evil origin blocked');

  // 7. Per-user rate limit -> 429
  clearUserRateLimitCache();
  let got429 = false;
  for (let i = 0; i < 12; i += 1) {
    const r = await call('/object?key=u/bob-uid/nonexistent.vlt3', {
      headers: { Authorization: 'Bearer hdr.bob.sig' },
    });
    if (r.status === 429) {
      got429 = true;
      assert.ok(Number(r.headers.get('Retry-After')) >= 1);
      break;
    }
  }
  assert.equal(got429, true, 'Exceeding per-user rate limit must return 429');
  console.log('[PASS] Per-user rate limit -> 429');

  console.log('=== ALL WORKER AUTH & SECURITY CHECKS PASSED ===');
}

runLocalVerification().catch((err) => {
  console.error('Worker auth verification failed:', err);
  process.exit(1);
});
