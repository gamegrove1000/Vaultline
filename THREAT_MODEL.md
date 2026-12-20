# Vaultline Threat Model

## 1. Trust Boundaries & Cryptography
- **Client-side only encryption:** All photos, videos, documents, metadata, album names, and embeddings are encrypted in the browser/device using `libsodium-wrappers-sumo` (`Argon2id`, `XChaCha20-Poly1305`, `crypto_secretstream_xchacha20poly1305`, `crypto_box_seal`, `crypto_sign_detached`).
- **Zero-knowledge server:** Passwords, plain master keys, recovery phrases, and plaintext files are never sent to Supabase, Cloudflare Workers, or Cloudflare R2.

## 2. Attacker Scenarios

### A. Attacker with Database Access (Supabase Postgres)
- **Can do:** Read `wrapped_master_key`, `key_check`, encrypted metadata blobs, SHA-256 hashes of encrypted files, device public keys, and usage counters.
- **Cannot do:** Decrypt any photo, video, filename, GPS coordinate, album name, or master key without the user's passphrase (protected by Argon2id + XChaCha20-Poly1305). Cannot read other users' rows when RLS (`auth.uid() = user_id`) is enabled.

### B. Attacker with Object Storage Access (Cloudflare R2)
- **Can do:** Read `VLT1`/`VLT2`/`VLTM` ciphertext blobs and sizes, or delete/corrupt blobs.
- **Cannot do:** Decrypt any media or metadata, or forge valid ciphertext (detected via Poly1305 authentication tags and SHA-256 verification).

### C. Attacker with a Stolen Phone
- **If phone is locked / Vaultline is locked:** IndexedDB thumbnails (`thumb_cache`) are encrypted with `XChaCha20-Poly1305`; memory keys are cleared on lock/inactivity (`sodium.memzero`).
- **If phone is unlocked and Vaultline is open:** Attacker can view already-unlocked media until auto-lock triggers or another device revokes the stolen phone.

## 3. Security Controls Implemented
- Supabase RLS (`supabase/schema.sql`) locking every table to `auth.uid() = user_id`.
- R2 Worker Bearer token auth, path-traversal prevention (`isValidR2Key`), 5-minute single-file upload tokens with size limit (`50 MB` per part / configurable max), and signed Host confirmation verification (`crypto_sign_detached`).
- Rate limiting & lockouts (`src/rateLimit.js`) on login, signup, pairing, and recovery.
- Strict security headers & CSP (`public/_headers`).
- 5-minute pairing code expiry and one-time sealed key wipe (`src/deviceCrypto.js`).

## 4. What Remains Before Public Launch
- Wrap device private keys with Android Keystore / Electron `safeStorage` in native builds.
- Upgrade `host-app` Electron to `^45.8.2` to clear the 2 Electron dev-dependency advisories.
- Apply `supabase/schema.sql` and deploy `worker/r2-worker.js` with `WORKER_AUTH_TOKEN` and `ALLOWED_ORIGIN` secrets.
