import test from 'node:test';
import assert from 'node:assert/strict';
import worker, {
  isValidR2Key,
  isAuthorizedWorkerRequest,
  getCorsHeaders,
  clearJwtCache,
  clearUserRateLimitCache,
} from '../worker/r2-worker.js';
import { DevicePairingStore, generateDeviceKeypair, PAIRING_TTL_MS } from '../src/deviceCrypto.js';
import { generateRecoveryAndMasterKey } from '../src/crypto.js';

function createMemoryDeviceStorage() {
  let state = null;
  return {
    async load() {
      return state ? JSON.parse(JSON.stringify(state)) : null;
    },
    async save(next) {
      state = JSON.parse(JSON.stringify(next));
    },
  };
}

test('Worker rejects unauthenticated requests, static tokens, cross-user keys, and path traversal R2 keys', async () => {
  clearJwtCache();
  clearUserRateLimitCache();

  assert.equal(isValidR2Key('../etc/passwd'), false);
  assert.equal(isValidR2Key('/leading-slash.vlt2'), false);
  assert.equal(isValidR2Key('u/user-1/bad key!.vlt3'), false);
  assert.equal(isValidR2Key('u/user-1/abc-123_photo.vlt3'), true);

  const store = new Map();
  const env = {
    ALLOWED_ORIGINS: 'https://localhost,https://subern.app',
    VAULT_BUCKET: {
      async get(k) {
        const v = store.get(k);
        return v ? { body: v } : null;
      },
      async put(k, v) {
        store.set(k, new Uint8Array(v));
      },
      async delete(k) {
        store.delete(k);
      },
    },
    verifyUserFn: async (jwt) => {
      if (jwt === 'hdr.user1.sig') return { id: 'user-1', email: 'u1@example.com' };
      return null;
    },
  };

  // No token -> 401
  const unauthReq = new Request('https://worker.example/object?key=u/user-1/abc.vlt3');
  assert.equal(isAuthorizedWorkerRequest(unauthReq, env), false);
  const res401 = await worker.fetch(unauthReq, env);
  assert.equal(res401.status, 401);

  // Legacy static shared token (non-JWT) -> 401
  const staticReq = new Request('https://worker.example/object?key=u/user-1/abc.vlt3', {
    headers: { Authorization: 'Bearer super-secret-static-token' },
  });
  const resStatic401 = await worker.fetch(staticReq, env);
  assert.equal(resStatic401.status, 401);

  // Bad key (path traversal) -> 400
  const badKeyReq = new Request('https://worker.example/object?key=../secret', {
    headers: { Authorization: 'Bearer hdr.user1.sig' },
  });
  const res400 = await worker.fetch(badKeyReq, env);
  assert.equal(res400.status, 400);

  // Another user's namespace -> 403
  const otherUserReq = new Request('https://worker.example/object?key=u/user-2/secret.vlt3', {
    headers: { Authorization: 'Bearer hdr.user1.sig' },
  });
  const res403 = await worker.fetch(otherUserReq, env);
  assert.equal(res403.status, 403);
});

test('Worker CORS strictly honours ALLOWED_ORIGINS / ALLOWED_ORIGIN and never emits wildcard or unknown origins', async () => {
  const env = {
    WORKER_AUTH_TOKEN: 'super-secret-token',
    ALLOWED_ORIGINS: 'https://subern.app, http://localhost:5173',
    ALLOWED_ORIGIN: 'https://vault.example',
  };

  const allowedHeaders = getCorsHeaders(env, new Request('https://worker.example/object', {
    headers: { Origin: 'https://subern.app' },
  }));
  assert.equal(allowedHeaders['Access-Control-Allow-Origin'], 'https://subern.app');
  assert.equal(allowedHeaders.Vary, 'Origin');

  const legacySingleHeaders = getCorsHeaders(env, new Request('https://worker.example/object', {
    headers: { Origin: 'https://vault.example' },
  }));
  assert.equal(legacySingleHeaders['Access-Control-Allow-Origin'], 'https://vault.example');

  const unknownHeaders = getCorsHeaders(env, new Request('https://worker.example/object', {
    headers: { Origin: 'https://evil.example' },
  }));
  assert.equal(unknownHeaders['Access-Control-Allow-Origin'], undefined);

  const missingOriginHeaders = getCorsHeaders(env, new Request('https://worker.example/object'));
  assert.equal(missingOriginHeaders['Access-Control-Allow-Origin'], undefined);

  const wildcardEnvHeaders = getCorsHeaders(
    { ALLOWED_ORIGINS: '*' },
    new Request('https://worker.example/object', { headers: { Origin: 'https://evil.example' } })
  );
  assert.equal(wildcardEnvHeaders['Access-Control-Allow-Origin'], undefined);
});

test('Pairing code expires after 5 minutes and wipes sealed key after one use', async () => {
  const storage = createMemoryDeviceStorage();
  const store = new DevicePairingStore(storage);
  const { masterKey } = await generateRecoveryAndMasterKey();
  const phoneKeys = await generateDeviceKeypair();

  const session = await store.createPairingSession('host-1');
  const expiredTime = session.createdAt + PAIRING_TTL_MS + 1000;

  await assert.rejects(
    () =>
      store.submitPairingRequest(
        session.code,
        { id: 'p1', name: 'Phone', type: 'phone', publicKeyB64: phoneKeys.publicKeyB64 },
        expiredTime
      ),
    { message: 'Pairing code expired. Generate a new one.' }
  );

  // Fresh session: completePairing wipes encryptedMasterKey after one use
  const fresh = await store.createPairingSession('host-1');
  await store.submitPairingRequest(fresh.code, {
    id: 'p2',
    name: 'Phone',
    type: 'phone',
    publicKeyB64: phoneKeys.publicKeyB64,
  });
  await store.approvePairingRequest(fresh.code, masterKey);
  const restored = await store.completePairing(
    fresh.code,
    phoneKeys.publicKeyB64,
    phoneKeys.privateKeyB64
  );
  assert.deepEqual(restored, masterKey);

  const state = await store.loadState();
  assert.equal(state.pairings[fresh.code].encryptedMasterKey, null);
  assert.equal(state.pairings[fresh.code].status, 'completed');
});
