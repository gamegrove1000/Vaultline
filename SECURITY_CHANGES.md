# Vaultline Security Changes — Key Handling Review

This document explains the Part 1 key-derivation upgrade in plain language for a human security reviewer.

## What Changed

1. **Argon2id runs ONCE on unlock, at a stronger preset (`MODERATE`):**
   - Previously, `crypto_pwhash` (Argon2id, `INTERACTIVE` preset, 64 MiB) was called separately for every photo, thumbnail, and metadata item when raw passwords were passed into encrypt/decrypt helpers.
   - Now, `unlockAccountKey(password, salt)` runs Argon2id **once** when the user unlocks the app, using libsodium's stronger **`MODERATE`** preset (`OPSLIMIT_MODERATE`, `MEMLIMIT_MODERATE`).
   - The resulting 32-byte `accountKey` is kept **in memory only** (`appState.accountKey` and worker memory) and is explicitly zeroed out via `sodium.memzero` (`lockSessionKeys()` and `clearWorkerPoolKeys()`) when the app locks. It is never written to disk, `localStorage`, or logs.

2. **New `VLT3` file format and `VLM3` metadata format (per-file subkeys):**
   - Each new file generates a fresh random 64-bit `subkeyId` and derives a unique 32-byte per-file key using `sodium.crypto_kdf_derive_from_key(32, subkeyId, "VLT3FILE", accountKey)`.
   - Each file is encrypted with libsodium `crypto_secretstream_xchacha20poly1305` using a fresh random 24-byte secretstream header (nonce).
   - Each metadata item (`VLM3`) similarly derives a unique 32-byte key with context `"VLT3META"` and a fresh random 24-byte XChaCha20-Poly1305 nonce.
   - Every per-file subkey is zeroed out immediately in a `finally` block after encrypting or decrypting that file.

3. **Full Backward Compatibility & Safe Optional Upgrade:**
   - All legacy formats (`VLT1`, `VLT2`, `VLTM`, `VLTW`) remain 100% readable without modifying or deleting any existing user files.
   - An optional background helper (`upgradeOldFileToVlt3`) decrypts a legacy blob, re-encrypts as `VLT3`, decrypts the new `VLT3` blob, and verifies a BLAKE2b-256 hash match against the original plaintext before returning `{ verified: true }`.
   - A rollback feature flag (`setLegacyPerFileArgon2Flag(true)`) allows switching back to legacy `VLT2`/`VLTM` writes without code changes if ever needed.

4. **Unchanged Safety Guarantees:**
   - End-to-end encryption remains on-device only; servers and family hubs never receive plaintext, passwords, or keys.
   - SHA-256 verification before confirmation, the 2-copy rule before `"Free up space"`, Trash, and 12-word recovery are completely untouched.
