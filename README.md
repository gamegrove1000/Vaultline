# Subern

**Subern** is a private, end-to-end encrypted photo and file vault that works across **Android** (`com.subern.app`), **Web / PWA**, and **Subern Laptop** (`com.subern.host`). Every photo, video, and note is encrypted on your device before leaving it, backed up through zero-knowledge cloud storage (Supabase + Cloudflare R2), and automatically collected onto your personal or family laptop (`Desktop\Subern Photos`).

---

## Platforms & Architecture

| Component | Location | Identifier / Details |
| --- | --- | --- |
| **Web & PWA App** | `src/`, `index.html`, `public/` | Vite + Three.js vault opening + `libsodium-wrappers-sumo` |
| **Android App** | `android/` | Capacitor native shell (`com.subern.app`, WorkManager auto-backup, Share target, Quick Settings tile, Biometrics) |
| **iOS App** | `ios/` | Capacitor iOS project (`com.subern.app`) |
| **Subern Laptop (Desktop Host)** | `host-app/` | Electron host app (`com.subern.host`, product name `Subern Laptop`, tray sync & family laptop support) |
| **Cloudflare R2 Storage Worker** | `worker/` | `subern-storage` Worker (`worker/r2-worker.js`, `worker/wrangler.toml`) |
| **Supabase Schema & Migrations** | `supabase/`, `FAMILY_SETUP.sql` | Postgres tables, RLS policies, and `SECURITY DEFINER` family/device RPCs |

---

## Security & Compatibility Model

- **On-Device Encryption (`src/crypto.js`):** Unlocking derives a 32-byte account key once using `Argon2id` (`MODERATE` preset). Files (`VLT3`) and metadata (`VLM3`) use unique per-item subkeys derived via `crypto_kdf_derive_from_key` and `XChaCha20-Poly1305` / `secretstream`.
- **Zero-Knowledge Server:** Plaintext files, passwords, 12-word recovery keys, and master keys never leave your device. Cloudflare R2 (`subern-storage`) verifies Supabase JWTs and enforces per-user (`users/<uid>/...`) and per-group (`groups/<groupId>/...`) path isolation.
- **2-Copy Safety & Trash:** `Free up phone space` verifies at least two intact copies (including SHA-256 verification on the laptop) before requesting native OS deletion.
- **Legacy Compatibility (`src/legacyCrypto.js`):** Existing `VLT1`, `VLT2`, `VLTM`, `VLTW` encrypted files, legacy key-check labels, and one-time storage/host migrations (`src/storageMigration.js`, `host-app/migration.js`) remain 100% compatible.

---

## Quick Setup

1. **Install dependencies:**
   ```bash
   npm install
   npm --prefix host-app install
   ```
2. **Configure environment variables:**
   Copy `.env.example` to `.env` and fill in your Supabase URL, anon key, `VITE_STORAGE_API_URL`, and `VITE_APP_BASE_URL` (never commit `.env`).

---

## Development, Testing & Build Commands

### Tests
- **Root unit & regression tests:**
  ```bash
  npm test
  ```
- **Subern Laptop (`host-app`) tests:**
  ```bash
  node --test host-app/test/syncEngine.test.js host-app/test/importEngine.test.js
  ```

### Web & PWA
- **Local dev server:**
  ```bash
  npm run dev
  ```
- **Production web build:**
  ```bash
  npm run build
  ```

### Android (`com.subern.app`)
- **Build web assets & sync Capacitor Android:**
  ```bash
  npm run android:sync
  ```
- **Build Debug & Release APKs:**
  ```bash
  cd android
  ./gradlew assembleDebug assembleRelease
  ```

### Subern Laptop (`com.subern.host`)
- **Run locally:**
  ```bash
  npm --prefix host-app start
  ```
- **Package Windows directory / installer (without publishing):**
  ```bash
  npx --prefix host-app electron-builder --win --dir
  ```

### Cloudflare Worker (`subern-storage`)
- **Dry-run bundle check (no deploy):**
  ```bash
  cd worker
  npx wrangler deploy --dry-run --outdir ./dist-dry-run
  ```

---

## Documentation

- [SETUP_STEPS.md](SETUP_STEPS.md) — Supabase & Cloudflare setup guide
- [RENAME_MANUAL_STEPS.md](RENAME_MANUAL_STEPS.md) — Manual dashboard checklist (Cloudflare, Supabase, GitHub, Hosting, Google Play)
- [THREAT_MODEL.md](THREAT_MODEL.md) — Trust boundaries & security controls
- [DESIGN.md](DESIGN.md) — Design tokens, palette, and typography
- [TEST_REPORT.md](TEST_REPORT.md) — Core verification matrix
