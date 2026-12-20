# Vaultline Hand-Off Guide

## 1. Code Map
- **Encryption & Key Derivation:** [src/crypto.js](file:///c:/Users/Param%20Turakhia/OneDrive/Desktop/Vaultline/src/crypto.js) (`Argon2id`, `VLT2` 4 MB `secretstream`, `VLT1` legacy, `wrapMasterKey`/`unwrapMasterKey`), [src/shamir.js](file:///c:/Users/Param%20Turakhia/OneDrive/Desktop/Vaultline/src/shamir.js) (2-of-3 trusted contacts).
- **Key Storage:** In-memory session keys cleared via `sodium.memzero`; encrypted thumbnail cache in [src/thumbCache.js](file:///c:/Users/Param%20Turakhia/OneDrive/Desktop/Vaultline/src/thumbCache.js); device keypairs in [src/deviceCrypto.js](file:///c:/Users/Param%20Turakhia/OneDrive/Desktop/Vaultline/src/deviceCrypto.js); inactivity lock in [src/securityAuth.js](file:///c:/Users/Param%20Turakhia/OneDrive/Desktop/Vaultline/src/securityAuth.js).
- **Delete & Safety Logic:** [src/restoreAndFreeSpace.js](file:///c:/Users/Param%20Turakhia/OneDrive/Desktop/Vaultline/src/restoreAndFreeSpace.js) (50-item batches, live uncached hash check, Trash), [src/cleanup.js](file:///c:/Users/Param%20Turakhia/OneDrive/Desktop/Vaultline/src/cleanup.js), [host-app/hostLibrary.js](file:///c:/Users/Param%20Turakhia/OneDrive/Desktop/Vaultline/host-app/hostLibrary.js).
- **Host Confirmation & R2:** [worker/confirmHandler.js](file:///c:/Users/Param%20Turakhia/OneDrive/Desktop/Vaultline/worker/confirmHandler.js), [worker/retentionPolicy.js](file:///c:/Users/Param%20Turakhia/OneDrive/Desktop/Vaultline/worker/retentionPolicy.js), [worker/r2-worker.js](file:///c:/Users/Param%20Turakhia/OneDrive/Desktop/Vaultline/worker/r2-worker.js).
- **Threat Model & Tests:** [THREAT_MODEL.md](file:///c:/Users/Param%20Turakhia/OneDrive/Desktop/Vaultline/THREAT_MODEL.md), [TEST_REPORT.md](file:///c:/Users/Param%20Turakhia/OneDrive/Desktop/Vaultline/TEST_REPORT.md).

## 2. Known Weaknesses
- Device private keys in web `localStorage` and `host-sign-key.json` are not yet wrapped with OS Keystore / Electron `safeStorage`.
- `host-app` uses `electron@33.4.11` (upgrade to `^45.8.2` before shipping).
- Legal pages (`privacy.html`, `terms.html`, `contact.html`) are drafts awaiting lawyer review.

## 3. Before Real Users Checklist
1. Have an Indian lawyer review `privacy.html`, `terms.html`, and `contact.html` and remove the `DRAFT` banner.
2. Remove the `"Test build. Do not store real photos yet."` banner.
3. Apply `supabase/schema.sql` in Supabase and deploy `worker/r2-worker.js` with `WORKER_AUTH_TOKEN` and `ALLOWED_ORIGIN`.
4. Upgrade `host-app` Electron to `^45.8.2` and wrap native keys in Android Keystore / Electron `safeStorage`.
5. Run `npm test` and `npm run build` after any final change.
