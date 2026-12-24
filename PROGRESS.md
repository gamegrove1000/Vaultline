# Subern Progress

## Done
- Created a minimal plain HTML + JavaScript + Vite project (`package.json`, `index.html`, `src/main.js`).
- Added `.gitignore` so `.env` and `node_modules/` are never uploaded to GitHub.
- Added `.env` and `.env.example` with placeholders for Supabase and Cloudflare R2 keys.
- Initialized local Git repository, connected it to the origin remote, and pushed the first commit to `main`.
- Installed `libsodium-wrappers-sumo` and `@scure/bip39`, and built browser-only encryption/decryption + 12-word recovery phrase & master-key wrapping helpers (`src/crypto.js`).
- Built a multi-image encrypted gallery (`index.html`, `src/main.js`) where you can pick one or more photos, add more anytime, view them, and download them.
- Added browser-side photo metadata extraction (`src/metadata.js` using `exifr`) for date taken, GPS location, camera, width, height, and orientation.
- Encrypted metadata inside its own encrypted metadata blob (`encryptMetadata` / `decryptMetadata` in `src/crypto.js`), never in plain text.
- Restored the original `dateTaken` into downloaded JPEG EXIF headers (`restoreDateTakenInFile` via `piexifjs`) and preserved the original filename on download.
- Built Account & Recovery page (`account.html`, `src/account.js`) with Create Account, Log In, **Test my recovery phrase** (verifies 12 words without changing anything), **Recover account** (12 words + new password), and **Change password** (logged-in users). Only the Argon2id + XChaCha20-Poly1305 wrapped master key and encrypted key check are stored—never the plain password or plain master key.
- Added `vite.config.js` for multi-page builds (`index.html` and `account.html`).
- Rebuilt uploading as a persistent queue (`src/uploadQueue.js`, `src/queueStorage.js`, `index.html`, `src/main.js`) with:
  - Progress bar and per-file status list
  - 3-concurrent-file limit (never loading all files into memory at once)
  - Automatic retries up to 3 times on failure
  - IndexedDB persistence so unfinished uploads resume after a page refresh
  - Duplicate skipping by comparing the SHA-256 hash of the original file
- Added **Timeline, Albums, Favourites, Search, and Virtual Scrolling** (`src/galleryLogic.js`, `index.html`, `src/main.js`, `src/queueStorage.js`):
  - Timeline grouped by Month and Year (newest first) using `dateTaken`
  - Encrypted albums (album names and memberships stored encrypted via `encryptMetadata` in IndexedDB)
  - Favourites (`★`/`☆` toggle and Favourites-only filter)
  - Browser-side search by filename and date range (`From` / `To`) after decrypting the metadata index (using cached salt-to-key derivation in `src/crypto.js` for speed)
  - Virtual scrolling (`getVisibleRowRange` renders only visible rows so 5,000+ photos stay fast)
- Upgraded original-file encryption to versioned **`VLT2`** (`src/crypto.js`) using libsodium's `secretstream` (`crypto_secretstream_xchacha20poly1305`) in **4 MB chunks**, while keeping full backward compatibility with **`VLT1`** legacy uploads.
- Updated `hashFileSha256` (`src/uploadQueue.js`) to hash in 4 MB slices so 2 GB+ files never load all into memory.
- Added R2 multipart upload client (`src/r2Upload.js`) buffering >=5 MB parts and Cloudflare Worker (`worker/r2-worker.js`, `worker/wrangler.toml`).
- Added **Video Previews & Playback** (`src/videoPreview.js`, `src/main.js`, `index.html`):
  - Captures a JPEG thumbnail frame + video duration in the browser
  - Creates a **480p MP4 proxy** with `ffmpeg.wasm` for videos under **300 MB**
  - Encrypts and uploads both thumbnail and 480p proxy alongside the original
  - Shows a **▶ play icon and duration** on video cards; tapping plays the decrypted 480p proxy inline, and **Fetch Original** downloads/decrypts the original video
- Added **Instant Photo Viewer & Encrypted Thumbnail Cache** (`src/thumbCache.js`, `src/metadata.js`, `src/crypto.js`, `src/queueStorage.js`, `src/main.js`, `index.html`):
  - Generates a 480px JPEG preview thumbnail for photos on upload too
  - Tapping/viewing a photo opens the lightbox **immediately** with the preview, then decrypts and swaps in the full-quality original in the background
  - Caches decrypted thumbnails in IndexedDB **encrypted with `XChaCha20-Poly1305` using the session/master key** (`EncryptedThumbCache`) so the gallery loads instantly on the next visit
  - Enforces a **500 MB** LRU cache size limit and adds a **Clear Cache** button with live MB usage display
- Added **Devices & Encrypted Pairing** (`devices.html`, `src/devices.js`, `src/deviceCrypto.js`):
  - Each device (`web`, `phone`, `host`) generates its own libsodium `crypto_box_keypair()` locally
  - **Devices screen** lists paired devices with name, type, last seen, active/revoked status, and a **Revoke** button
  - **Pairing flow** shows a scannable **QR code** (`qrcode`) and a 6-character **short code**, lets a new device request pairing with its public key, and transfers the master key encrypted via `crypto_box_seal` (never in plain form)
- Created the **Electron Host desktop app** in `host-app/` (`package.json`, `main.js`, `preload.js`, `index.html`, `renderer.js`, `tray-icon.png`) with login/pairing screen, storage folder picker, vault items list, and system-tray background mode when closed.
- Added **Host Auto-Sync Engine** (`host-app/syncEngine.js`) that downloads missing originals, verifies SHA-256 against the vault record, saves them under `<storageFolder>/YYYY/MM/`, re-verifies on disk, retries & logs on mismatch, and sends a libsodium-signed `"confirmed"` message.
- Added **Item Statuses & Verified R2 Deletion** (`src/itemStatus.js`, `worker/confirmHandler.js`, `worker/r2-worker.js`, `src/main.js`):
  - Status icons on every gallery card: `⬆️ uploading`, `☁️ vault only`, `☁️💻 vault and host`, `💻 host only`
  - Cloudflare Worker deletes the large original from R2 (keeping the small encrypted preview) **only** if the confirmation is signed by an active paired device and the SHA-256 hash matches.
- Added **Device Heartbeat & Host-Only Fetch Requests** (`src/deviceCrypto.js`, `src/fetchRequests.js`, `src/devices.js`, `src/main.js`, `worker/r2-worker.js`):
  - Paired devices send a 20s heartbeat and show **Online** / **Offline** (60s timeout) on the Devices screen
  - Opening/fetching a `"host only"` original creates a queued fetch request; if the Host is offline, shows `"Stored on [device name], currently offline"` and keeps the request queued until the Host comes back online
  - When online, the Host uploads a temporary encrypted copy to R2 with a **24-hour expiry** (`/host/temp-upload` and `/host/temp-object` in `worker/r2-worker.js`)
- Wrapped the web app as an Android app using **Capacitor** (`capacitor.config.json`, `android/` project, and `"android:sync"` script in `package.json`), keeping all 30 tests and web features working.
- Added **Restore & Free Up Space** (`src/restoreAndFreeSpace.js`, `index.html`, `src/main.js`):
  - **Restore Selected to Gallery:** select photos via checkboxes and save them back with original `dateTaken` (EXIF) and album names restored
  - **Free Up Space:** shows only photos on the phone confirmed on the Host (`"vault and host"` or `"host only"`), displays a clear **Warning Screen** listing every file and MB to be removed, re-verifies each SHA-256 hash on the Host, and requires confirmation before removing any phone copy
- Added automated tests (`tests/fetchRequests.test.js`, `tests/restoreAndFreeSpace.test.js`), synced to `android/`, and verified all **33 tests pass** (`npm.cmd test`).

- Completed **Security Audit & Hardening**:
  - Added Bearer token auth, CORS origin restriction, and R2 key path-traversal validation to `worker/r2-worker.js`
  - Added 5-minute pairing code expiry, one-time sealed key wipe, and XSS-safe DOM rendering (`textContent`) in `src/deviceCrypto.js` and `src/devices.js`
  - Added **Lock Vault** (`memzero`s all keys & clears decrypted index) and immediate password input clearing in `index.html` / `src/main.js`
  - Created `supabase/schema.sql` with strict Row-Level Security (`auth.uid() = user_id`)
  - Added `tests/securityAudit.test.js` and verified all **35 tests pass** (`npm.cmd test`)
- Created the **Subern Design System, Motion System & Night Sky** (`DESIGN.md`, `src/styles/tokens.css`, `src/styles/base.css`, `src/styles/motion.css`, `src/motion.js`, `src/nightSky.js`, `src/uiFeedback.js`, `design.html`).
- Redesigned all screens to match `DESIGN.md`:
  - **Access (`account.html`, `src/account.js`):** centred column on Night Sky, underline inputs, calm copy, 3×4 staggered recovery phrase with 3-word confirmation + Copy/Print, and `<1.5s` skippable brass-ring vault-opening moment.
  - **Gallery & Viewer (`index.html`, `src/main.js`, `src/galleryLogic.js`):** slim sticky topbar, edge-to-edge justified 2px mosaic with virtual scrolling, corner status dots, tap-and-hold selection + bottom action bar, brass line-art empty state, ceremonial full-screen **Free Up Space** (count-up + sequential brass-tick checks) & **Restore** sequences, and pure-black full-screen viewer with auto-hiding chrome, swipe/arrow navigation, pinch/double-tap zoom, bottom brass progress line, and slide-in metadata/device info panel.
  - **Command Room (`devices.html`, `src/devices.js`):** 4 light-serif count-up KPIs, device panels with breathing status dots and brass storage bars, animated Phone→Vault→Host SVG data path, At-Risk list, and live mono activity feed.
  - **Brand & Mobile Polish:** `public/logo.svg`, `public/manifest.webmanifest`, PWA & Android launcher/splash icons, safe areas (`env(safe-area-inset-*)`), and mobile bottom navigation bar.

- **Phase 1 (Stop Lost Photos) Complete:**
  - Enforced live uncached SHA-256 re-verification in batches of 50 before each Free Up Space batch, failing safe (deleting nothing) if offline, missing hash, or verification error (`src/restoreAndFreeSpace.js`)
  - Moved deleted phone copies to Trash (`trashed: true`) instead of permanent deletion, and added confirmation guard on `emptyTrash` (`src/cleanupPage.js`)
  - Enforced strict 2+ verified copies (`isPhotoSafe`) and added **Test restore** (`testRestoreRandomFive`) comparing 5 random photos byte-for-byte
  - Added `"Test build. Do not store real photos yet."` banner across all app pages
  - Added Phase 1 simulation tests (`tests/phase1Safety.test.js`: corrupted file, Host offline mid-sync, half-uploaded file, deleted Host file) — all **54 tests pass** (`npm.cmd test`)

- **Phases 2–9 Complete:**
  - **Phase 2:** Shamir's Secret Sharing 2-of-3 trusted contacts (`src/shamir.js`), calm warning copy, 3-month reminder & printable Emergency Kit (`emergency-kit.html`)
  - **Phase 3:** Rate limiting & lockouts (`src/rateLimit.js`), 5-min single-file size-limited R2 links (`worker/r2-worker.js`), strict CSP/headers (`public/_headers`), `THREAT_MODEL.md`
  - **Phase 4:** Host Library rules (`host-app/hostLibrary.js`: single-copy removal guard, >20 manual-delete pause, storage budget & 10% free-space guard, verified library move, weekly integrity check)
  - **Phase 5 & 6:** India Privacy Policy, Terms & Grievance pages (`privacy.html`, `terms.html`, `contact.html`) with DRAFT lawyer notice, unticked consent & age checkboxes + account deletion (`account.html`, `src/account.js`)
  - **Phase 7:** Quiet usage counter (`src/usageCounter.js`) & admin totals (`admin.html`). **Cost controls to build later:** plan limits, preview compression tuning, cleanup of abandoned multipart uploads, and cost alerts.
  - **Phase 8 & 9:** `TEST_REPORT.md` (all **58 automated tests pass**) and `HANDOFF.md` for human reviewers.

## What Works
- Local Vite dev server runs and builds `index.html`, `account.html`, and `devices.html` cleanly.
- Built the Android debug APK (`android/app/build/outputs/apk/debug/app-debug.apk`), installed it onto your connected Android phone via ADB, and launched the app.
- Capacitor Android project (`android/`) is synced with the latest `dist/`.
- `.env` is ignored by Git and was not uploaded to GitHub.
- Browser-side Argon2id + `VLT2` 4 MB chunked `secretstream` encryption/decryption (plus `VLT1` backward compatibility), EXIF date-taken extraction and restoration on download, 12-word recovery phrase master key generation/restoration, master key wrapping/unwrapping, recovery verification, and password change.
- Concurrent 3-at-a-time upload queue with progress bar, per-file status, 3 automatic retries, streaming SHA-256 duplicate skipping, and IndexedDB resume after refresh.
- Virtual-scrolling Month/Year timeline, encrypted albums, favourites, browser-side filename + date-range search, encrypted video thumbnails + 480p proxy playback + Fetch Original, instant photo viewer (preview → full quality swap), and 500 MB encrypted IndexedDB thumbnail cache with Clear Cache.
- Device keypairs, Devices list with Online/Offline heartbeat + Revoke, QR/short-code pairing with `crypto_box_seal` encrypted master key transfer, and `"host only"` fetch requests with 24h encrypted R2 expiry.
- Restore selected photos (with original dates & albums) and Free Up Space (Host hash re-verification + warning screen + confirmation).
- Electron `host-app` with system tray, `YYYY/MM` SHA-256-verified sync, **Import from folder** (streaming 100k+ photos/videos without freezing, local encryption, preview+index-only upload), signed confirmations, and 30-day / configurable 5 GB cap R2 original retention.
- Switched monospace font to **Google Sans Code** (`src/styles/tokens.css`, `src/styles/base.css`, `DESIGN.md`).
- Added **Notifications** (`src/notifications.js`, `devices.html`, `src/devices.js`) with user toggles for all 5 alerts (Host offline > 3 days, vault > 80%, backup finished, integrity problem, requested original available) routing to Android push or web in-app notices.
- Added **Multiple Hosts, Redundancy Rule & Repair Job** (`src/redundancy.js`, `src/restoreAndFreeSpace.js`) requiring >=2 verified copies (`2 Hosts` or `1 Host + vault`) before Free Up Space, auto-replicating to a second Host, and repairing corrupt/lost files.
- Added **Local Network Direct Transfer** (`src/localTransfer.js`, `index.html`) authenticating paired Hosts on Wi-Fi via libsodium signatures, transferring directly with a `"Direct"` + brass dot badge, and falling back to cloud automatically.
- Updated `--radius-sharp` to mellow `10px` curved corners (`src/styles/tokens.css`, `DESIGN.md`).
- Added **Encrypted Sharing & Family Albums** (`src/sharing.js`, `share.html`, `src/shareViewer.js`): random key per share in URL `#key=` fragment, expiry, optional password, view-only mode, revoke, and public-key family album key exchange (`crypto_box_seal`).
- Added **Cleanup & Trash** (`src/cleanup.js`, `cleanup.html`, `src/cleanupPage.js`): exact & near-duplicate detection, best-copy suggestion (resolution + sharpness), and Trash (`moveToTrash`, `restoreFromTrash`, `emptyTrash`).
- Added **Optional On-Device Smart Search** (`src/smartSearch.js`, `index.html`, `src/main.js`): background batch indexing and local embedding cosine-similarity search.
- Increased corner radius to smooth `18px` curves (`src/styles/tokens.css`, `DESIGN.md`).
- Prepared **iOS (iPhone) Capacitor project** (`ios/`, `@capacitor/ios`, `src/iosBackup.js` with `"Backup Now"` & opportunistic foreground upload).
- Added **Export My Data, Verify Backup & Printable Emergency Kit** (`host-app/exportTool.js`, `emergency-kit.html`).
- Added **Passkey (WebAuthn), Inactivity Auto-Lock & Security Audit Log** (`src/securityAuth.js`).
- Added **Files Vault** (`src/filesVault.js`, `files.html`) for PDFs, text, audio, and any file with folder support & inline preview.
- Added **On-Device Memories** (`src/memories.js`, `memories.html`) for "On this day", GPS+date trip detection, and daily highlight.
- Applied final **Pure Jet-Black (`#000000`) & Smoked-Glass** polish (`src/styles/tokens.css`, `src/styles/base.css`, `index.html`) on floating bars.
- Removed all moving background/UI animations and switched borders to **frosted white** (`rgba(255, 255, 255, 0.16)`) with frosted-glass card/bar surfaces (`src/styles/tokens.css`, `src/styles/motion.css`, `src/styles/base.css`).
- Made **Forgot Password? Recover with 12 Words** a prominent button on `account.html`.
- Connected **Supabase Auth + Postgres `vault_accounts` database** (`src/supabaseClient.js`, `src/account.js`) so you can sign up and log in with your Gmail (with `localStorage` fallback when `.env` keys are empty).
- Ran final security audit (`npm audit`: 0 vulnerabilities in root app), verified all **50 tests pass** (`npm.cmd test`), built `dist/`, synced to `android/`, and rebuilt the final `app-debug.apk`.

- **Part 1 (Remove Decorative Animation & Simplify UI) Complete:**
  - Deleted unused decorative animation files (`src/nightSky.js`, `src/motion.js`, `src/styles/motion.css`).
  - Removed all decorative motion: drifting-points canvas/grain/vignette, animated Phone–Cloud–Laptop SVG diagram, count-up numbers, border-draw, button sweep, breathing status dots, staggered reveals, and the vault-opening ring intro.
  - Replaced with a plain `#000000` deep-black background and kept only real-feedback motion (progress bars, simple `.v-spinner` loading spinner, and quick `150ms` menu fades).
  - Updated `DESIGN.md` to state "No decorative motion".
  - Removed unnecessary pairing/clutter buttons on `devices.html` to focus on the core backup flow.

- **Parts 2, 3, 4 & Final Checks Complete:**
  - Created Desktop folder `Desktop\Subern Photos` (migrating from the legacy Photos folder) and set it as default in `host-app/main.js` with an **Open Folder** button (`shell.openPath`).
  - **Part 2 (Instant Automatic Laptop Transfer):** Added `host-app/transferManager.js` with launch-at-startup (`app.setLoginItemSettings`), instant checks on startup/wake/network/60s backup/Supabase Realtime, chunked `.part` resumable downloads (3 concurrent, 5 retries with backoff), SHA-256 verification before confirmation, `powerSaveBlocker`, <15% battery / plugged-in / Wi-Fi-only / <5% free disk-space guards.
  - **Part 3 ("Transfer to laptop now"):** Added `src/transferCommands.js`, topbar & multi-select **"Transfer selected"** buttons in `index.html` / `src/main.js`, and **"Transfer to laptop now"** + Pause / Resume / Cancel on `devices.html` / `src/devices.js` and **Sync now** in `host-app`. Enforced paired-device Ed25519 signature verification and double-press deduplication.
  - **Part 4 (Clear Transfer Status):** Added plain-text Transfer Status panels with normal `<progress>` bars, laptop online/last-seen + battery state, waiting/transferring/done counts, speed/ETA, failures with Retry, and last 50 transfers history.
  - **Final Checks:** Added `tests/transferChecks.test.js` and `TRANSFER_TEST_REPORT.md` — all **65 automated tests pass** (`npm.cmd test`).

- **Part 1 (Warm, Friendly Look & Feel) Complete:**
  - Installed `motion` (Motion One) for smooth 60fps spring animations.
  - Updated `src/styles/tokens.css`, `src/styles/base.css`, and `DESIGN.md` with warm deep dark surfaces (`#0C0B0A`), warm amber/soft gold accent (`#E8AD48`), `Fraunces` headings, `Nunito` body (`17px+`), `56px` pill buttons, `26px` soft rounded cards, gentle shadows, and `2px` rounded icons.

- **Part 2 (Simple Home Screen) Complete:**
  - Replaced `index.html` with a calm, effortless Home screen (`src/home.js`) showing only a warm greeting, 3 big round buttons (**Upload photos**, **My photos**, **Keys**), one calm **Laptop** card, and a gentle **Free up phone space** suggestion when safe.
  - Preserved the full gallery as `gallery.html` and added `src/smoothMotion.js` (Motion One springs, haptics, reduced-motion support).

- **Parts 3 & 5 (Three Main Actions & Simple Setup) Complete:**
  - Simplified `gallery.html` & `src/main.js` with friendly Upload progress ring (`Moving X photos to the cloud` → `Your photos are safe`), plain-language viewer/gallery actions, and **More** menu.
  - Simplified `account.html` & `src/account.js` into a 3-step setup with progress dots, plain-language **Your keys** screen (`Copy`, `Print`, `I saved them`, `Check my keys`), no codes/pairing jargon, and `"A new laptop was added to your account"` security notice helper.

- **Parts 4 & 6 (Simple Laptop Screen & 60fps Motion) Complete:**
  - Simplified `devices.html` & `src/devices.js` into a clean **Laptop** screen with a soft progress ring, big **Send all photos to laptop**, **Send selected photos to laptop**, **Get photos from laptop**, and **Pause** buttons, while keeping all technical tools safely hidden under **Settings > Advanced**.
  - Simplified `host-app/index.html` & `host-app/renderer.js` into a clean single-window Laptop app (`"All photos are on this laptop"` / `"Getting your photos..."` circle, **Get photos from cloud now**, **Open my photos folder**, **Free up laptop space**, and email+password sign-in without QR/6-digit codes on the main path).

- **Final Checks (Simple App) Complete:**
  - Added `tests/simpleApp.test.js` and `SIMPLE_APP_TEST.md` (8/8 checks PASS).
  - Kept all safety logic (`src/restoreAndFreeSpace.js`, `src/crypto.js`, `src/cleanup.js`, `host-app/transferManager.js`) intact underneath.

- **SPA, Offline Fonts, Native Polish & Performance Overhaul Complete:**
  - **Part 1 (SPA):** Converted `index.html` into a unified Single-Page App with `src/spaRouter.js`, `src/appState.js` (shared `libsodium` + `supabase` + session unlock), permanent `#spa-bottom-nav`, scroll restoration, and Android hardware back-button handling.
  - **Part 2 (60fps Motion):** Added `animateTabTransition`, `animateCardsFirstTime`, shared-element `animatePhotoOpen` / `animatePhotoClose`, `animateCloudPulse`, `animateSuccessCheck`, `animateCountNumber`, and `v-skeleton` shimmer (`src/smoothMotion.js`).
  - **Part 3 (Native Android Feel):** Added `@capacitor/haptics`, `@capacitor/status-bar`, `@capacitor/splash-screen`, `@capacitor/app` (`src/nativeBridge.js`), `#0E0D0C` splash/status/nav bar theme (`styles.xml`, `capacitor.config.json`), disabled WebView rubber-band/tap-flash/text-select, and enforced `>=48px` tap targets.
  - **Part 4 (Offline WOFF2 Fonts & One Cohesive Palette):** Replaced Google Fonts `@import` with bundled `@fontsource/fraunces` & `@fontsource/plus-jakarta-sans` (`src/styles/base.css`), unified palette (`#0E0D0C`, `#181614`, `#F5EFE6`, `#E5A94C`), updated `DESIGN.md`.
  - **Part 5 (Web Worker & 5,000-Photo Virtual Scroll):** Added `src/decryptWorker.js`, `src/workerDecryptClient.js`, and `VirtualGalleryController` (`src/spaGallery.js`) with `IntersectionObserver`, `decoding="async"`, object URL revocation, and 20-ahead preloading.
  - **Part 6 & Final Checks:** Wrote `tests/spaPolish.test.js` & `POLISH_REPORT.md` (all **74 automated tests pass**) and built the Release APK.

- **Android Parts 1–3 (MediaStore Access, WorkManager Auto-Backup & Real Free Up Space) Complete:**
  - Built native Kotlin `PhotoLibraryPlugin.kt` (`MediaStore` listing, chunked `readChunk`, Android 13+/14+ partial permission handling, `MediaStore.createDeleteRequest` on Android 11+, battery settings shortcut).
  - Built `AutoBackupWorker.kt` + `BootReceiver.kt` (`WorkManager` with Wi-Fi-only, charging-only, <15% battery pause, exponential backoff, daily catch-up, `MediaStore` content trigger, foreground notification, and boot resume).
  - Added `src/photoLibrary.js`, `src/autoBackup.js`, Home Auto-Backup controls, **"Keep backups running"** brand guides (Xiaomi, Samsung, Oppo, Realme, Vivo, OnePlus), and real **Free up phone space** modal with `tests/freeUpSpaceReal.test.js`.
  - **Android Permissions Explained (Plain English for Google Play):**
    - `INTERNET` & `ACCESS_NETWORK_STATE`: Upload encrypted backups and check if Wi-Fi is connected.
    - `READ_MEDIA_IMAGES`, `READ_MEDIA_VIDEO`, `READ_MEDIA_VISUAL_USER_SELECTED`, `READ_EXTERNAL_STORAGE` (≤ Android 12): Read your chosen photos and videos so the app can encrypt and back them up.
    - `ACCESS_MEDIA_LOCATION`: Keep original GPS location inside encrypted photo details when permitted.
    - `RECEIVE_BOOT_COMPLETED`, `WAKE_LOCK`, `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_DATA_SYNC`: Keep automatic backups running reliably in the background and resume after phone restarts.
    - `POST_NOTIFICATIONS`: Show a quiet progress notification during long video backups and alert you if your laptop has been offline for 3+ days.
    - `USE_BIOMETRIC` & `VIBRATE`: Unlock your photos with fingerprint/face and give gentle button tap feedback.

## What Is Next
- **Part 4 & Final Checks:** Always-on Laptop app hardening (single instance, `--hidden` tray startup, crash self-restart & sanitized log, tray health states, 60s heartbeat, auto-update, Windows `.exe` / Mac `.dmg` installer config) and `DAILY_USE_REPORT.md`.
- Create the Cloudflare Worker for presigned R2 upload/download URLs, wire up multi-image R2 upload, and add the second photo-viewing page (`decrypt.html`).

## Daily Use Upgrade (Parts 1–4)
- **Part 1 (Android Photo Library):** Added native Kotlin `PhotoLibraryPlugin.kt` using `MediaStore` with `READ_MEDIA_IMAGES`, `READ_MEDIA_VIDEO`, `READ_MEDIA_VISUAL_USER_SELECTED`, and `READ_EXTERNAL_STORAGE` (Android <=12), plus friendly permission rationale and partial-access guidance.
  - *Android Permission Reasons (for Google Play):* `READ_MEDIA_IMAGES` & `READ_MEDIA_VIDEO` read the user's photos/videos so Subern can encrypt and back them up to their private cloud and laptop; `READ_MEDIA_VISUAL_USER_SELECTED` supports Android 14+ partial access; `ACCESS_MEDIA_LOCATION` preserves GPS metadata in encrypted backups; `RECEIVE_BOOT_COMPLETED`, `WAKE_LOCK`, `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_DATA_SYNC`, and `POST_NOTIFICATIONS` keep background backups running reliably with a quiet notification.
- **Part 2 (Background Auto-Backup):** Added `AutoBackupWorker.kt` (`WorkManager`), `BootReceiver.kt`, Wi-Fi/charging defaults, `src/autoBackup.js`, and "Keep backups running" battery optimization guides for Xiaomi, Samsung, Oppo, Realme, Vivo, and OnePlus.
- **Part 3 (Real Free Up Space):** Implemented `MediaStore.createDeleteRequest` in `PhotoLibraryPlugin.kt` with live hash re-verification, batching of 50, album/favourite exclusions, and 5 safety tests in `tests/freeUpSpaceReal.test.js`.
- **Part 4 (Always-On Laptop App):** Updated `host-app/main.js`, `host-app/index.html`, `host-app/renderer.js`, `host-app/package.json`, and added `host-app/crashGuard.js` and `host-app/autoUpdate.js` for login startup (`--hidden`), single-instance lock, 10s sleep/wake reconnect, `powerSaveBlocker` toggle, sanitized crash self-restart, tray health indicator, 60s heartbeat, silent auto-update, lid-closed help note, and `electron-builder` NSIS/DMG installer targets.
- **Final Checks:** Added `tests/dailyUse.test.js` and `DAILY_USE_REPORT.md` covering all 11 daily-use scenarios.

## Android Crash Fix & Family Storage
- **Android Startup Crash Fix:** Captured `crash.log` via `adb logcat` (`NoSuchMethodException: androidx.work.impl.WorkDatabase_Impl.<init> []`), added R8/ProGuard keep rules in `android/app/proguard-rules.pro` for `WorkManager`, `RoomDatabase`, `AppStartup`, and the app package, and verified both Debug and Release APK builds.
- **Family Storage (Hub):** Added RLS tables (`hubs`, `hub_members`, `hub_invites`) in `supabase/schema.sql`, `src/familyHub.js` (single-use expiring codes, 5-attempt lockout, owner approval, quotas, 30-day removal protection, 2-copy rule), `host-app/familySync.js` (locked-only `Family/<member>/` storage), `src/familyUi.js` + `#view-family` UI, Family notifications in `src/notifications.js`, `tests/familyHub.test.js`, and `FAMILY_REPORT.md`.

- **Launch Readiness — Parts 1 & 2 (Share Target & Quick Access):** Added lightweight native `ShareReceiverActivity.kt` (`ACTION_SEND`, `ACTION_SEND_MULTIPLE`, `image/*`, `video/*`) with translucent bottom sheet, thumbnail strip, destination picker, biometric/password unlock, signed-out state, and `Wi-Fi only` override; added `ShareUploadService.kt` (`foregroundServiceType="dataSync"`) streaming `ClipData` URIs with SHA-256 deduplication and quiet progress notifications without ever deleting phone copies; added Sharing Shortcut (`"Send to laptop"`) via `ShortcutManagerCompat` + `shortcuts.xml` (`"Send photos"`, `"Back up now"`) and Quick Settings tile `BackupTileService.kt` (`"Back up now"`) without `SYSTEM_ALERT_WINDOW`; unified gallery `"Send to laptop"` and upload sheet through `src/shareSender.js`.

- **Launch Readiness — Part 3 (Pre-Launch Security & Clean-Up):** Set `android:allowBackup="false"` with `data_extraction_rules.xml` and `backup_rules.xml` excluding all app data; gated `design.html` and `admin.html` out of release builds (`VITE_RELEASE_BUILD=true` in `vite.config.js`); added `admin_roles`, `is_subern_admin()`, and `get_admin_usage_totals()` RLS protection in `supabase/schema.sql` + `getAdminTotals` guard in `src/usageCounter.js`; replaced main-screen jargon with plain language and a subtle `"Beta"` badge; configured `versionName "0.1.0"`, `versionCode 1`, `scripts/bump-version.mjs`, and gitignored `keystore.properties` release signing; added in-app + public `delete-account.html`, `"Send feedback"`, `"Share crash report"`, and crash-proof startup fallback.

- **Launch Readiness — Part 4 (First-Time Setup for Family & Friends):** Created `src/onboarding.js` (3-screen first-run onboarding with 3-word typed Keys check, 3-day & 30-day gentle Keys check reminders, and `"Try a test restore first"` gate before `"Free up phone space"`), created `setup-laptop.html` (4-step laptop setup guide reachable from the Laptop card), and wired all flows in `index.html` and `src/appShell.js`.

- **Performance Overhaul — Part 0 (Baseline & Performance Panel):** Added `src/perfMonitor.js` (`PerformanceTracker` timing `readFile`, `hash`, `makePreview`, `encrypt`, `upload`, `download`, `decrypt`, `render`), added hidden Performance panel under Settings > Advanced, and recorded real 10-photo (9,912 ms / 991 ms per photo) and 200-photo (198.2 s) baselines in `PERFORMANCE_REPORT.md`.

- **Performance Overhaul — Parts 1 & 2 (Single-Unlock VLT3 Key Derivation & Fast Gallery Worker Pool):** Added `unlockAccountKey()` using Argon2id MODERATE once on unlock, `VLT3` per-file `crypto_kdf_derive_from_key` + `VLM3` per-item metadata encryption (zero Argon2id per photo/thumbnail/metadata), full backward-compatible decryption for `VLT1`/`VLT2`/`VLTM`/`VLTW`, optional verified background `upgradeOldFileToVlt3()`, legacy rollback feature flag (`setLegacyPerFileArgon2Flag`), memory-only key wiping (`lockSessionKeys`), and a 2–4 Web Worker decryption pool (`src/workerDecryptClient.js` + `src/decryptWorker.js`) initialized once with `accountKey`.

- **Performance Overhaul — Part 3 (Fast Safe Upload Pipeline):** Added native Android `getNativeThumbnail` (`MediaStore.loadThumbnail` / `MediaMetadataRetriever`), `hashMediaFile` (streaming 256 KB native SHA-256), and `stageChunkBinary` (4–8 MB binary cache chunks, zero base64 over bridge) to `PhotoLibraryPlugin.kt` & `src/photoLibrary.js`; created `src/fastUploadPipeline.js` with quick fingerprint pre-skip + full SHA-256 before upload, <= 64 MB bounded in-flight memory, adaptive concurrency (4 Wi-Fi, 2 mobile, 1 thermal/<20%, pause <=15% battery), idempotent upload IDs, and no `ffmpeg.wasm` proxy during upload (charging-only helper).

- **Performance Overhaul — Part 4 (First Big Import 200 GB+ Flow):** Added `src/bigImport.js` (`buildBigImportPlan`, `BigImportController` with USB cable, Same Wi-Fi, and Internet batched modes, 5 GB cloud waiting safety limit with clear pause message, and restart-resumable checkpoints) and wired the `"First big import"` sheet in `index.html` and `src/appShell.js`.

- **Performance Overhaul — Part 5 (Verification, Benchmarks & Security Review):** Measured AFTER benchmarks (10 photos: 9,912 ms -> 30.65 ms, 323x faster; 200 photos: 198.2s -> 0.37s, 538x faster), updated `PERFORMANCE_REPORT.md`, added `SECURITY_CHANGES.md`, and added `tests/performanceAndVlt3.test.js` covering golden-file legacy decryption, VLT3 tamper/wrong-key/truncation tests, 10/1,000/20,000 fake photos + 5 large videos, battery/Wi-Fi/restart/5 GB cloud limit, and safety invariants.

- **Launch Polish — Parts 4–8 (Export, Help, Private Crash Reports, Update Prompt, Optional 2FA):** Added `src/exportData.js` (`exportDecryptedLibrary`, `verifyBackupSample`), `help.html` (4-step laptop setup + FAQ + zero-PII Contact, linked from Settings, Laptop card, and first-run), `src/crashReporter.js` + native `MainActivity.java` crash handler + `crash_reports` RLS, `src/appUpdate.js` + `app_config` minimum-version upload gate, `src/twoFactorAuth.js` (optional TOTP + 8 backup codes), `tests/launchPolishParts4to8.test.js`, and updated `LAUNCH_READY_REPORT.md` with all 12 Final Checks.

- **Reality Overhaul — Part 0 (Audit & Cleanup):** Wrote `AUDIT.md` classifying every multi-device feature (real vs simulated) and moved the in-memory `FamilyHubService` out of `src/` into `tests/helpers/inMemoryFamilyHub.js` so no in-memory simulation exists in the production app.

- **Reality Overhaul — Part 2 (Real Family & Multi-Device Backend):** Wrote `FAMILY_SETUP.sql` and `supabase/migrations/20261221000001_family_real_backend.sql` with all RLS tables (`devices`, `family_groups`, `family_group_members`, `family_group_codes`, `family_laptops`, `family_laptop_codes`, `family_laptop_members`, `family_album_items`, `join_attempts`, `transfer_commands`, `private_server_secrets`) and `SECURITY DEFINER` RPCs; upgraded and deployed `worker/r2-worker.js` live to Cloudflare with real Supabase JWT verification, R2 path/membership checks, server-only `CODE_HMAC_SECRET`, unambiguous `FAM-`/`LAP-` codes, code normalisation, wrong-type detection, and per-account/per-IP rate limiting; added `src/familyBackend.js`.

- **Reality Overhaul — Parts 1 & 3–6 (4-Tab SPA, Redirects, Personal vs Family Split, FAM- Group & LAP- Laptop, Error Messages & Connection Check):** Redirected all 7 legacy standalone pages (`devices.html`, `gallery.html`, `account.html`, `cleanup.html`, `files.html`, `memories.html`, `share.html`) into the single 4-tab SPA (`Home`, `Photos`, `Devices`, `Settings`); simplified `Home` to one top banner slot, greeting, one status sentence with coloured dot, two big round buttons (`Upload photos`, `Send to laptop`), conditional `Free up phone space`, and `Getting started` checklist; split `Devices` into `Personal` vs `Family` with two distinct cards (`Family Group` with `FAM-XXXX-YYYY` phone-to-phone codes, sealed-box group key wrapping/rotation, and shared `Family Album`; `Family Laptop` with `LAP-XXXX-YYYY` laptop-generated codes); updated `host-app` to issue real `LAP-` codes and approve phones live; added Part 6 plain-English error messages and `Connection check` under `Settings > Advanced`.

- **Reality Overhaul — Parts 7 & 8 (Live 3-Account E2E Verification, Release Gate & Setup Guide):** Added `scripts/e2e-real-family.mjs` (live 3-account `owner`/`member`/`stranger` test against real Supabase Auth + live Cloudflare R2 Worker), `scripts/release-check.mjs` (`npm run release:check`: 111 unit tests + `VITE_RELEASE_BUILD=true` bundle/secret/nav/plain-language gate + live E2E test), `scripts/verify-supabase-setup.mjs` (`npm run verify:supabase`), `FAMILY_TEST_REPORT.md`, and `SETUP_STEPS.md`. Fixed HTTP status handling and per-account/per-IP household rate-limit thresholds in `worker/r2-worker.js`, redeployed live (`3ed5ad42-2b76-40d6-bd90-5746a5169a62`), and verified `npm run release:check` passes 100%.

- **Living Sky Overhaul — Part 1 (Time-of-Day Theme Engine & Bundled Typography):** Implemented 4 local-time sky phases (`dawn` 5–8, `day` 8–17, `dusk` 17–20, `night` 20–5) with 20-second CSS `@property` colour interpolation, `Appearance: Auto, Day, Night` (Auto default), Day palette (`#FAF5ED` cream/beige, `#8F2426` deep red accent, `#261C18` soft dark-brown text), Night palette (`#070914` → `#182040` indigo-to-near-black sky, `#F5EFE6` warm cream text, `#E6B15C` warm gold accent, `#8F2426` highlights), dim light-mode-safe `:root` fallback, synced status/system bar icon styles, and bundled local `Fraunces` + `Plus Jakarta Sans` with `tabular-nums` (`src/styles/tokens.css`, `src/theme.js`, `src/styles/base.css`).

- **3D Vault Journey — Parts 1 & 2 (Safety Net Capability Probe & Procedural Three.js Vault Door):** Added `src/vaultCapability.js` (WebGL2/WebGL probe, device memory, Android version, battery saver, reduced-motion, 300ms FPS benchmark -> `HIGH`/`MEDIUM`/`LOW` tier + `Settings > Advanced` override, lazy `import('three')` only on `HIGH`/`MEDIUM`, silent 2D fallback, and hard `2.5s` opening watchdog), `src/vaultPerfRecorder.js` (strict geometry/material/texture/renderer disposal + `< 8 MB` GPU memory & frame-time recorder), `src/vaultAudio.js` (synthesized `< 3 KB` Web Audio bolt clunk, wheel tick, latch click, whoosh — OFF by default), and `src/vaultDoorScene.js` (procedural `< 10,000`-triangle 3D Vault Door with outer frame, hinge pivot, bevelled cream/crimson disc, 12 retractable rim bolts, 60 instanced dial ticks, 6-spoke brass wheel with ball ends & keyhole hub, procedural PMREM reflections, and additive light spill).

- **3D Vault Journey — Parts 3 & 4 (Opening Sequence, Failed-Unlock Jiggle, Opening Modes & Auto-Lock Closing):** Added `src/vaultOpeningController.js` implementing cold-start light-slit reveal, 2.28s Full unlock sequence (wheel turn with 30-degree haptic ticks, 12 bolts retracting 40ms apart, hinge swing + warm light spill, camera push-through, 0.3s Home crossfade), 150ms tap-anywhere skip, failed-unlock wheel jiggle without lockout, Launch 1–3 Full -> Launch 4+ Quick (~0.96s) -> `< 5 min` instant return, `Opening animation: Full, Quick, Off` setting, and 0.8s auto-lock reverse closing animation.

- **3D Vault Journey — Parts 5, 6 & 7 (Calm Home Depth Scene, Shared-Renderer 3D Figurines, Milestone Moments & ASSETS.md):** Added `src/homeDepthScene.js` (single background WebGL canvas behind normal HTML with 150 dust motes on `HIGH`, 40 on `MEDIUM`, 0 on `LOW`, soft light shafts, `<= 12px` tilt/touch parallax, and automatic background/battery pause), `src/figurines.js` (5 procedural low-poly figurines — `key`, `depositBox`, `laptop`, `shield`, `familyFigures` — rendered via ONE shared offscreen WebGLRenderer capped at 3 live figurines on screen with tap spin + haptic and 2D fallback), `src/milestones.js` (4 skippable `<= 1.4s` milestone moments capped at once per day), and `ASSETS.md`.

- **3D Vault Journey — Parts 8, 9, 10 & Final Checks (Mechanical Sounds, Perf/Memory Recorder, Accessibility & VAULT_JOURNEY_REPORT.md):** Wired `Opening animation` (`Auto`/`Full`/`Quick`/`Off`), `Mechanical sounds` (OFF by default), `Haptic feedback`, `Lock door now` (0.8s closing sequence + `InactivityAutoLock`), `3D graphics tier` override (`Auto`/`High`/`Medium`/`Low`), `3D & motion recorder` under `Settings > Advanced`, TalkBack live announcements (`"Vault unlocked"` / `"Vault locked"`), Android `enableOnBackInvokedCallback="true"`, `tests/vaultJourney.test.js`, and `VAULT_JOURNEY_REPORT.md`.

## Subern Rename Progress
- **Part 1 (Baseline Fix & Inventory) — Complete:**
  - Completed case-insensitive repo-wide inventory across code, configs, Android, iOS, Electron laptop app, Cloudflare Worker, SQL, docs, scripts, package names, and folders (3 matching paths; 131 raw matched files / 512 lines; 341 primary non-derived lines excluding logs & Capacitor synced `assets/public/` copies).
  - Created `RENAME_PLAN.md` grouping every occurrence into `user-visible text`, `identifier`, `storage key`, `URL`, `document`, and `DO-NOT-CHANGE`, plus edge-case notes.
  - Preserved the pre-existing `src/vaultDoorScene.js` improvements and aligned `tests/vaultJourney.test.js:49,51` (`0.92` -> `0.90`, `1.15` -> `1.18`) to match `bolt.userData.retractedRadius = 0.90`.
  - Removed obsolete tracked log files `crash.log` and `phone_launch.log` via `git rm` (leaving the legacy release APK until Part 3).
  - Verified `npm.cmd test` passes **117/117** tests (0 failures).
- **Part 2 (`legacyCrypto` Centralization & Legacy Decryption Tests) — Complete:**
  - Created `src/legacyCrypto.js` containing the `"LEGACY: do not rename, it would break decryption"` comment and exporting all legacy file/meta/wrap magic headers, `LEGACY_KEY_CHECK_PLAINTEXT`, `LEGACY_KEY_CHECK_AAD`, `LEGACY_KDF_CONTEXT_FILE`, `LEGACY_KDF_CONTEXT_META`, `LEGACY_RECOVERY_AUTH_PREFIX`, worker compatibility keys/peppers, and legacy storage/host migration prefixes.
  - Updated `src/crypto.js` to import all format/KDF/key-check constants from `src/legacyCrypto.js` and removed all remaining legacy brand literals (`subern_flag_legacy_crypto`, error text) with zero logic changes.
  - Added `tests/legacyCrypto.test.js` proving raw byte-exact `VLT1`, `VLT2`, `VLT3`, `VLTM`, `VLM3`, `VLTW`, `keyCheck`, and `recovery_auth_hash` blobs still decrypt and verify identically.
- **Part 3 (Android & iOS Native App Rename to `com.subern.app`) — Complete:**
  - Removed the legacy release APK via `git rm` after verifying side-by-side co-installation with `com.subern.app`.
  - Updated `capacitor.config.json`, `android/app/src/main/assets/capacitor.config.json`, and `ios/App/App/capacitor.config.json` to `appId: "com.subern.app"`, `appName: "Subern"`.
  - Moved all 8 Kotlin/Java files from the legacy package directory to `android/app/src/main/java/com/subern/app/` and updated packages, `AndroidManifest.xml` (`"Send to Subern"`, `Theme.Subern.ShareSheet`), `build.gradle` (`namespace = "com.subern.app"`, `applicationId "com.subern.app"`, `versionCode 2`, `versionName "0.1.0"`), `proguard-rules.pro`, `strings.xml`, `styles.xml`, `shortcuts.xml`, Keystore alias (`subern_biometric_key_v1`), WorkManager unique names (`subern_*`), notification channels (`subern_*`), and SharedPreferences names (`subern_*`), keeping all existing vault door launcher/splash icons.
  - Updated `ios/App/App/Info.plist` (`Subern`) and `ios/App/App.xcodeproj/project.pbxproj` (`PRODUCT_BUNDLE_IDENTIFIER = com.subern.app`).
  - Updated `tests/launchReady.test.js` paths (`com/subern/app/`) and `"Open Subern to sign in"`.
  - Verified `npm.cmd test` (**119/119** pass), `npm.cmd run android:sync`, `gradlew.bat assembleDebug assembleRelease` (`app-debug.apk` & `app-release.apk`), and ADB side-by-side co-installation (old app ID + `com.subern.app`) & crash-free launch on `Medium_Phone_API_37.0`.
- **Part 4 (Web App, PWA & Storage Migration) — Complete:**
  - Created `src/storageMigration.js` with synchronous `migrateSyncStorage` (all `localStorage`/`sessionStorage` keys -> `subern_*` without overwriting newer values, setting `subern_storage_migrated_v1`) and asynchronous `migrateAsyncStorage` (safe IDB probe that aborts missing DBs, multi-version legacy queue DB -> `subern_db_v1`, legacy keystore DB -> `subern_keystore_v1`, and `CacheStorage` migration).
  - Wired `migrateSyncStorage()` synchronously before reads in `theme.js`, `appShell.js`, `devices.js`, `main.js`, `cleanupPage.js`, `shareViewer.js`, and `admin.html`, and `await migrateAsyncStorage()` before IndexedDB opens in `queueStorage.js`, `deviceKeyStore.js`, and `bootApp()`.
  - Added `tests/storageMigration.test.js` (3 tests) verifying sync non-overwrite/idempotency, safe IDB probe, IDB v2/v3 + CryptoKey migration, and CacheStorage migration.
  - Updated `index.html` (`<title>Subern</title>`, `application-name`, `apple-mobile-web-app-title`, UI copy), `public/manifest.webmanifest`, redirect/admin/design HTML pages, and all Part 4 `src/*.js` storage keys, Realtime channels (`subern_host_commands`, `subern-family-live`), and UI strings (plus wired `LEGACY_RECOVERY_AUTH_PREFIX` in `src/appShell.js`).
  - Verified `npm.cmd test` (**122/122** pass), `npm.cmd run build`, and `VITE_RELEASE_BUILD=true` build.
- **Part 5 (Laptop App & Browser Laptop Mode) — Complete:**
  - Updated `host-app/package.json` & `host-app/package-lock.json` (`name: "subern-host-app"`, `appId: "com.subern.host"`, `productName: "Subern Laptop"`, NSIS/Mac artifact names, `shortcutName`, `uninstallDisplayName`, and `build.files` bundling `../src/legacyCrypto.js` as `legacyCrypto.js`).
  - Added `host-app/migration.js` (`loadLegacyConstants()` portable ESM import via `pathToFileURL`, `migrateLegacyHostData()` copying `host-config.json`, `host-session.enc`, `host-sign-key.enc` from `LEGACY_HOST_USER_DATA_DIRS`, writing `.subern-migrated`, rewriting empty/missing `Desktop/<LEGACY_HOST_PHOTOS_DIR_NAME>` to `Desktop/Subern Photos` while preserving non-empty legacy folders).
  - Updated `host-app/main.js` (`app.whenReady` async migration before crash guard/config/session, `Subern Laptop` title/tray/login item, `app.setAsDefaultProtocolClient('subern')`, `"Choose Subern Storage Folder"`, removed hardcoded worker/Supabase URLs & tokens in favor of `STORAGE_API_URL` / `.env` / `cfg.storageApiUrl` with graceful unset errors), `host-app/autoUpdate.js` (`subern-laptop` / `Subern Laptop` feed config), `host-app/index.html`, `host-app/exportTool.js`, `host-app/test/importEngine.test.js`, `host-app/test/syncEngine.test.js`, `tests/dailyUse.test.js`, and `tests/familyHub.test.js`.
  - Added `host-app/test/migration.test.js` (3 tests covering `userData` migration, empty vs non-empty `Desktop` folder handling, idempotency, and `autoUpdate` feed config) with zero legacy brand literals in `host-app/`.
  - Cleaned stale `host-app/dist/` legacy build artifacts, verified `electron-builder --win --dir` packages `Subern Laptop.exe` with `legacyCrypto.js` inside `app.asar`, and verified `npm.cmd test` (**126/126** pass) and `node --test host-app/test/syncEngine.test.js host-app/test/importEngine.test.js host-app/test/migration.test.js` (**6/6** pass).
- **Part 6 (Cloud, Config & `RENAME_MANUAL_STEPS.md`) — Complete:**
  - Created `src/config.js` exporting `getStorageApiUrl()`, `getAppBaseUrl()`, `STORAGE_API_URL`, `APP_BASE_URL`, and `MISSING_STORAGE_API_URL_MESSAGE` (reading `window.__SUBERN_CONFIG__`, `import.meta.env`, and `process.env`; returning `''` when unset in Node/tests) and wired it into `src/sharing.js`, `src/accountDeletion.js`, `src/familyBackend.js`, `src/main.js`, `src/appShell.js` (preserving `LEGACY_RECOVERY_AUTH_PREFIX`), and `delete-account.html` with graceful config error handling and zero hardcoded worker/app URLs.
  - Updated `worker/wrangler.toml` (`name = "subern-storage"`, `[vars]` `APP_BASE_URL` & `ALLOWED_ORIGINS`, `bucket_name = "subern-vault"`) and `worker/r2-worker.js` (importing `LEGACY_WORKER_SYSTEM_STATE_KEY`, `LEGACY_WORKER_CODE_PEPPER`, `LEGACY_WORKER_HMAC_PEPPER` from `../src/legacyCrypto.js`; removing hardcoded `ALLOWED_LOCAL_ORIGINS`; enforcing `env.ALLOWED_ORIGINS` + `env.ALLOWED_ORIGIN` in `getCorsHeaders` without echoing unknown origins or emitting `'*'`), and verified `wrangler deploy --dry-run` bundles cleanly (no live deploy).
  - Updated `.env.example` with `APP_NAME=Subern`, `VITE_STORAGE_API_URL=`, `STORAGE_API_URL=`, `VITE_APP_BASE_URL=`, `APP_BASE_URL=`, and `ALLOWED_ORIGINS=` (leaving `.env` & `.env.test` untouched).
  - Updated `supabase/schema.sql`, `supabase/migrations/20261221000001_family_real_backend.sql`, `FAMILY_SETUP.sql`, and `tests/launchReady.test.js:81` (`is_subern_admin`, `normalize_subern_code`, `hash_subern_code`, and `DROP POLICY IF EXISTS` before every `CREATE POLICY`), preserving all table/column names and client-called RPCs.
  - Updated `SETUP_STEPS.md`, `scripts/e2e-real-auth.mjs`, `scripts/e2e-real-family.mjs`, `scripts/release-check.mjs`, `tests/securityAudit.test.js` (added strict `ALLOWED_ORIGINS` CORS test), and wrote `RENAME_MANUAL_STEPS.md` with beginner-friendly click-by-click instructions for Cloudflare, Supabase, GitHub, Netlify/Cloudflare Pages, and Google Play Console.
- **Part 7 (Legal Pages, Wordmark SVG, Docs, Sync & Final Verification) — Complete:**
  - Kept `public/logo.svg` (vault door) and created `public/wordmark.svg` (`"Subern"`, Fraunces serif, cream `#F4ECE1`/`#F5EFE6` & deep red `#8F2426`), plus integrated inline Fraunces `<svg>` wordmarks on the splash (`#vault-opening-overlay`), login (`#view-login`), and About Subern (`#view-settings`) screens in `index.html`.
  - Updated `privacy.html`, `terms.html`, `help.html`, `setup-laptop.html`, `contact.html`, and `emergency-kit.html` to `Subern`, `Subern Laptop`, `support@subern.app`, `Desktop\Subern Photos`, and `subern_devices_server_v1` (with `migrateSyncStorage()` in `help.html` and `"DRAFT, must be reviewed by a lawyer"` notices in `privacy.html` & `terms.html`).
  - Updated `package.json` & `package-lock.json` (`"name": "subern"`), created `README.md`, and updated all 18 historical `.md` report/spec files and `PROGRESS.md` with zero remaining legacy brand occurrences outside `src/legacyCrypto.js`, `RENAME_PLAN.md`, and git history.
  - Re-ran web builds (`npm run build` & `VITE_RELEASE_BUILD=true`), Capacitor Android sync (`npm run android:sync`), iOS `public/` sync, Android Debug & Release APKs (`assembleDebug assembleRelease`), Laptop `electron-builder --win --dir` (`Subern Laptop.exe`), and full unit test suites (root + `host-app`).
- **Status:** All 7 parts of the **Subern** rename are complete. Follow `RENAME_MANUAL_STEPS.md` when ready to update live Cloudflare, Supabase, GitHub, Web Hosting, and Google Play dashboards.
- **Upload Diagnosis (Part 0) Complete:**
  - Added granular upload step timings (`read`, `preview`, `lock`, `request`, `response`) to `src/perfMonitor.js` and Settings > Advanced > Performance timings.
  - Added 256 KB locked-blob **Upload check** (`src/uploadCheck.js`, `index.html`, `src/appShell.js`) under Settings > Advanced > Connection check (PUT -> GET -> byte verify -> DELETE with per-step timings and exact HTTP status or "network or CORS blocked").
  - Ran pre-fix diagnostics and documented exact root causes of the first-photo stall in `UPLOAD_DIAGNOSIS.md`.

- **Secure Cloud Helper / Worker (Part 1) Complete:**
  - Removed all `VITE_WORKER_TOKEN` references from app source (`src/r2Upload.js`, `src/shareSender.js`, `src/main.js`).
  - Hardened `worker/r2-worker.js` to require verified Supabase user JWTs on every request (with 60s SHA-256-keyed in-memory TTL cache), removed static `WORKER_AUTH_TOKEN` bypass, enforced `u/<user_id>/...` owner-only namespace with strict key validation (`400`/`403`), added `PUT /object` (<=20 MB) and `DELETE /object`, locked down CORS allowlist + `Access-Control-Max-Age: 86400`, added per-user `429` rate limit, and left `authorizeFamilyLaptopAccess` extension point.
  - Updated `worker/wrangler.toml` to `subern-storage` with `ALLOWED_ORIGINS`.
  - Added `scripts/verify-worker-auth.mjs` and `CLOUDFLARE_DEPLOY_STEPS.md`.

- **Fast Upload Pipeline (Part 2) Complete:**
  - Added `src/uploadCryptoWorker.js` and `src/uploadCryptoClient.js` for 1 MB-sliced off-thread reading, SHA-256 hashing, and `VLT3` locking using the session `accountKey` derived once (zero Argon2id per photo).
  - Upgraded `src/r2Upload.js` with `uploadLockedBlobToR2`: single `PUT /object` for `<= 20 MB` (15s `AbortController` timeout) and 8 MB / 3-concurrent resumable multipart with progress-based timeouts and `/multipart/abort` on cancel for `> 20 MB`.
  - Upgraded `src/metadata.js` (`createPhotoThumbnail`) to prefer native `MediaStore.loadThumbnail` binary when available with a ~100–150 KB canvas fallback.
  - Built `src/uploadManager.js` (`UploadManager`) and routed `src/shareSender.js` through it: parallel original + preview uploads, adaptive concurrency (4 Wi-Fi / 2 mobile data, pause < 15% battery), 20s per-step watchdog, backoff retries (`1s, 3s, 8s`), failure isolation, IndexedDB persistence + idempotent `u/<uid>/<sha256>.vlt3` keys for restart/network resume without duplicates, wake lock, and foreground service trigger for long runs.

- **Upload Experience (Part 3) Complete:**
  - Built `src/uploadSheet.js` and upgraded the `#spa-upload-modal` sheet in `index.html` and `src/appShell.js`:
    - Big overall SVG progress ring (`"3 of 9"`), plain-language step sentence (`"Locking photo 4"`, `"Sending photo 4"`), live speed & ETA, and per-photo thumbnail strip with spinner/tick/warning badges.
    - Pause/Resume, Cancel, and `"Keep going in the background"` controls + floating background progress pill (`#upload-bg-pill`). Closing the sheet or switching tabs never stops uploads.
    - Per-photo failure row with real reason + individual `Retry` button, plus 20s `"Still working, slow connection"` banner with `Retry`.
    - Light haptic tick per finished photo, success haptic at completion, and plain finish line (`"9 photos are safe in the cloud"`).
    - Main thread kept responsive via `requestAnimationFrame`-coalesced rendering and Web Worker 1 MB slicing.

- **Upload Proof & Release Gate (Part 4) Complete:**
  - Added `tests/uploadPipelineAndAuth.test.js` covering 9 small photos, corrupt file isolation, Wi-Fi cut/restore resume without duplicates, app restart resume, slow network timeout/backoff/stall notice, >20 MB 8 MB/3-parallel multipart + abort on cancel, 256 KB Upload Check, and 401/403/400 enforcement.
  - Added `VITE_WORKER_TOKEN`/`WORKER_AUTH_TOKEN` bundle scanning, `scripts/verify-worker-auth.mjs`, and `tests/uploadPipelineAndAuth.test.js` to `scripts/release-check.mjs` (`npm run release:check`).
  - Recorded real before/after per-step benchmarks for 1, 10, and 100 fake photos in `UPLOAD_PERF_REPORT.md`.

## Accounts, Reliable Session, Lock Screen, Email Reset & Real Family Backend (Subern)
- **Part 1 (Accounts One Source of Truth):** Removed `localStorage` account mirror (`vaultline_accounts_v1`) from `src/account.js`, added `migrateLegacyLocalAccountMirror` (upload -> read-back verify -> delete local copy) and `atomicSignup` (create auth user -> save `vault_accounts` -> read-back verify -> only then return Keys, rollback on any failure) in `src/authService.js`.
- **Part 2 (One Reliable Session):** Configured single Supabase client (`storageKey: 'subern_auth_session_v1'`, `persistSession: true`, `autoRefreshToken: true`), single `onAuthStateChange` handler, `waitForInitialSession()` gate, Capacitor `appStateChange` `startAutoRefresh`/`stopAutoRefresh` + `ensureFreshSession()`, never-sign-out-on-network-errors guard, and scrubbed auth event log (zero tokens, zero emails) in `src/supabaseClient.js` + `src/familyBackend.js`.
- **Part 3 (Locked Is Not Signed Out):** Upgraded `BiometricPlugin.java` and `src/biometricUnlock.js` to wrap ONLY the 32-byte master key (never password or plaintext) in Android Keystore with `setUserAuthenticationRequired(true)` (`BIOMETRIC_STRONG | DEVICE_CREDENTIAL`); separated LOCK screen (`resolveScreenState`) from login screen, added configurable background auto-lock (default 5 min), separated `Lock now` vs `Sign out` (wipes Keystore key), and added the missing `vault_accounts` 12-Keys repair flow.
- **Part 4 (Clear Sign-In Errors):** Removed in-memory `RateLimiter` login lockout, added `classifyAuthError` + automatic single network retry, live rate-limit countdown, Resend confirmation email button, and Send report button.
- **Part 5 (Password Reset by Email, Private Default & Opt-In Easy Recovery):** Built `/reset-password` (`reset-password.html`, `src/resetPassword.js`), 60s cooldown email reset using `APP_BASE_URL + "/reset-password"`, branded cream & deep red Subern templates (`supabase/email-templates/reset-password.html`, `confirm-signup.html`), `EMAIL_SETUP.md`, Private mode trusted-device re-wrap & no-trusted-device 12-Keys prompt, opt-in Easy Recovery toggle (OFF by default, plain consent, Edge Function `supabase/functions/easy-recovery/index.ts`, conditional Privacy Policy paragraph in `privacy.html` & Settings), and `atomicChangePassword` with version check, rollback on failure, and 24-hour previous wrapped key backup.
- **Part 6 (Real Family & Auth Hardening Migration):** Added `supabase/migrations/20261224000001_auth_recovery_and_family_hardening.sql` and updated `FAMILY_SETUP.sql` with `vault_accounts` versioning/24h backup columns and RLS-locked `easy_recovery_keys` + `easy_recovery_audit_log`.
- **Parts 7 & 8 (Devices Two-Page Split & Joining Feedback + `WelcomeMoment`):** Verified two-page `Personal | Family` split with separate `Family Group` and `Family Laptop` cards; built `src/welcomeMoment.js` and updated `src/familyUi.js` + `index.html` with complete-code button gating, spinner + double-tap prevention + 15-second slow-network notice, `"Waiting for [name] to allow you"` with live Realtime/10s polling + Cancel + background approval notification, clear failure messages for every error reason, and once-per-join `WelcomeMoment` (drawn SVG checkmark, warm glow, success haptic, name & storage allowance, `"Send my photos now"` and `"Done"`).
- **Part 9 (Tests, Release Gate & Reports):** Added `tests/authSessionAndWelcome.test.js` (22/22 PASS with UI audit, security & family suites), upgraded `scripts/e2e-real-auth.mjs` (recovery link generation, restart -> LOCK screen, Easy Recovery default-OFF), upgraded `scripts/release-check.mjs` (verifies `dist/reset-password.html`, zero `localStorage` account mirror writes, zero `EASY_RECOVERY_SECRET`/`service_role` leaks, zero in-memory family classes), upgraded `scripts/verify-supabase-setup.mjs` (`easy_recovery_keys` locked check + `easy_recovery_audit_log`), updated `SETUP_STEPS.md`, and wrote `AUTH_TEST_REPORT.md`.
## Living Sky UI & Face-On 3D Vault Door Overhaul (Subern)
- **Part 1 (One Simple App):** Enforced 4-tab bottom navigation (`Home`, `Photos`, `Devices`, `Settings`) in `index.html` and `src/styles/base.css`, kept all 7 legacy standalone pages redirecting into the SPA and 5 utility pages (`privacy.html`, `terms.html`, `help.html`, `setup-laptop.html`, `delete-account.html`) as simple Back-button pages with no bottom bar, updated visible brand labels to **Subern**, wired `Appearance: Auto / Day / Night` in Settings, and verified zero banned jargon on normal screens.
- **Part 2 (Look & Feel, Glass Surfaces, Spring Sheets & Time Scrubber):** Wired `startLivingSkyClock()` on boot (dawn/day/dusk/night 20s blend), enforced tiered glass surfaces (`backdrop-filter: blur(20px)` on at most 3 surfaces on `HIGH`/`MEDIUM`, solid translucent with no ambient motion on `LOW`), added spring-driven bottom sheets with half/full detents, drag handle, rubber-band, velocity snapping, and full interruptibility (`src/bottomSheet.js`), added Photos right-edge 60fps time scrubber with floating date bubble, month/year haptics, and "Jump to date" wheel pickers (`src/timeScrubber.js`), and standardized motion presets (`standard (300,30)`, `gentle (170,26)`, `snappy (500,35)`, `scale(0.97)` press, `8px` tab slide, `30ms` stagger capped at 8 items).
- **Part 3 (Face-On 3D Vault Door, Single Timeline, Collapse, Light Transition & Haptic Score):**
  - **Root cause of the sideways / edge-on door bug:** (1) `doorPivot` at left hinge `x = -1.24` (with `doorBody` at `+1.24`) was previously rotated by **negative** Y (`-0.36` in Quick mode, `-1.32` in Full mode), which by the Three.js right-hand rule swung the door **outward toward +Z directly into the camera lens** instead of inward (`+Y` rotates `(x,0,0)` into `(x cos θ, 0, -x sin θ)` away from the camera); (2) `camera.position.z` was hardcoded to `4.55` regardless of viewport aspect ratio, clipping >50% of the door width on portrait phones (390×844) so only the bevel edge was visible; and (3) `canvas.clientWidth` was read before layout settled on hidden overlays.
  - **Fix:** Rebuilt `src/vaultDoorScene.js` strictly face-on (`+Z` normal, disc thickness `0.22 / 1.20 = 0.183` of radius, `38°` FOV, `computeResponsiveCameraZ` fitting ~80% width portrait / ~70% height landscape with `ResizeObserver` + `orientationchange`), inward `+Y` left-hinge swing, collapsible 6-spoke wheel + shockwave ring + 24-mote dust puff + 12 bolts + blooming portal light shafts.
  - Rebuilt `src/vaultOpeningController.js` around one deterministic `evaluateOpeningTimeline(tSec, mode)` (Full 0.00–3.60s: ARRIVE 0–0.35s, SPIN 0.35–1.55s exact 720°, COLLAPSE 1.55–2.15s with 12 bolts 35ms apart & 4% push-in, OPEN 2.15–3.05s spring with overshoot, ENTER 3.05–3.60s light-as-transition into Home; Home tappable from 2.60s; Quick 1.80s; Auto-lock 0.90s; 4.5s hard watchdog; matching 2D SVG LOW-tier choreography).
  - Implemented `VaultHapticScore` in `src/vaultAudio.js` (hard caps: <=30 calls/sequence, >=40ms spacing, SPIN 12 ticks >=70ms apart ramping light→medium→light, COLLAPSE medium thud + bolt ticks + HEAVY release, OPEN medium pulse + soft heavy thud, ENTER soft success tap) with optional soft mechanical sounds **OFF by default**.
- **Part 4 (Inside the Vault, Figurines & Welcome to the Family):** Kept shared Home WebGL depth canvas (150/40/0 motes, <=12px parallax, auto-pause when hidden/backgrounded) and single-renderer 3D figurines (max 3 live), replaced WelcomeMoment with `playWelcomeToTheFamily()` (~2.5s smaller doorway + warm room + family figures & laptop figurine + family name + `"You're in"` + success haptic, strictly once per join), and updated `ASSETS.md` for Subern.
- **Part 5 & Final Checks (Preview Scrubber, Debug Route, Playwright WebGL Verification, Contact Sheet & DESIGN_QA.md):** Added Settings > Advanced "Preview opening animation" & "Preview Welcome moment" with `1x`/`0.5x`/`0.25x` speed and Play/Pause/Step `0.1s` scrubber; added `?debugDoor=1&t=...&tier=...` deterministic debug route; ran `scripts/capture-vault-frames.py` in headless Chromium (SwiftShader software WebGL) capturing all 20 HIGH + LOW frames and `animation-frames/opening-contact-sheet.png` with all automated assertions passing (`portrait ratio = 1.0`, `landscape ratio = 1.0`, `wheel = 720° at 1.55s`, `12/12 bolts retracted at 2.15s`, `door open 1.44 rad at 3.05s`, `Home tappable at 2.60s & visible at 3.60s`); updated `VAULT_JOURNEY_REPORT.md` and wrote `DESIGN_QA.md` (13/13 PASS).
