# Subern Rename Plan (`RENAME_PLAN.md`)

**Target Brand & Identifiers:**
- `APP_NAME = Subern`
- `APP_SLUG = subern`
- `APP_ID = com.subern.app`
- `HOST_APP_ID = com.subern.host`
- `HOST_PRODUCT_NAME = Subern Laptop`
- `WORKER_NAME = subern-storage`

## Inventory Scope & Counts

Case-insensitive search across the workspace (excluding `.git/`, `node_modules/`, `dist/`, `android/.gradle/`, `android/app/build/`, `android/build/`, `host-app/node_modules/`, `host-app/dist/`, `ios/App/Pods/`, `ios/App/build/`, `ios/App/App/public/`, and binary files) for patterns `vaultline`, `vault-line`, `vault_line`, `vault line`, plus filenames and folder names:

- **Matching file/folder paths:** `3`
  - `android/app/src/main/java/com/vaultline` (directory, plus `com/vaultline/app/`)
  - `Vaultline-Release.apk` (tracked APK binary; removed in Part 3 after Subern APKs build)
  - `.idea/Vaultline.iml` (untracked/gitignored IDE file)
- **Total raw matched text files:** `131` files (`512` lines)
- **Primary non-derived matched lines:** `341` lines across `109` files (excluding `crash.log` [116 lines], `phone_launch.log` [4 lines], and `20` Capacitor-synced derived copies under `android/app/src/main/assets/public/` [51 lines])
- **Plus non-`vaultline`-named compatibility constants/schemas:** File-format magic bytes & KDF labels (`VLT1`, `VLT2`, `VLT3`, `VLTM`, `VLM3`, `VLTW`, `VLT_CHECK`, `VLT3FILE`, `VLT3META`), Supabase table/column names & RPCs, and R2 object key patterns (`users/<uid>/...`, `groups/<groupId>/...`).

Every occurrence is grouped below into the 6 required categories:
1. `user-visible text`
2. `identifier`
3. `storage key`
4. `URL`
5. `document`
6. `DO-NOT-CHANGE`

---

## 1. `user-visible text`

### 1.1 Web HTML Pages & Manifest
| File | Line(s) / Symbol | Old | New | Part |
|---|---|---|---|---|
| `index.html` | L7 (`<title>`) | `Vaultline` | `Subern` | Part 4 |
| `index.html` | L20 (`#vault-opening-overlay` `aria-label`) | `Unlock Vaultline` | `Unlock Subern` | Part 4 |
| `index.html` | L25 (splash `.v-label`) | `Vaultline` | `Subern` (+ inline wordmark SVG in Part 7) | Part 4 / 7 |
| `index.html` | L58 (`#vault-gate-enter-btn`) | `Enter Vaultline` | `Enter Subern` | Part 4 |
| `index.html` | L79 (topbar brand span) | `Vaultline` | `Subern` | Part 4 |
| `index.html` | L91 (`aria-label`) | `Vaultline Lunar Sphere` | `Subern Vault Door` | Part 4 |
| `index.html` | L112 (`#login-hero-title`) | `Vaultline` | `Subern` (+ inline wordmark SVG in Part 7) | Part 4 / 7 |
| `index.html` | L206, L208 (`<!-- ... -->`, `aria-label`) | `Vaultline Door Centrepiece...` / `Vaultline Private Cloud` | `Subern Door Centrepiece...` / `Subern Private Cloud` | Part 4 |
| `index.html` | L378 (Laptop mode helper text) | `Install Vaultline on your laptop...` | `Install Subern on your laptop...` | Part 4 / 5 |
| `index.html` | L696 (Settings About footer) | `Vaultline 0.1.0 · Beta` | `Subern 0.1.0 · Beta` (+ inline wordmark SVG in Part 7) | Part 4 / 7 |
| `index.html` | L738 (`#perm-modal-body`) | `...Vaultline needs to see them...` | `...Subern needs to see them...` | Part 4 |
| `index.html` | L752 (battery modal body) | `...Allow Vaultline to run unrestricted:` | `...Allow Subern to run unrestricted:` | Part 4 |
| `public/manifest.webmanifest` | L2–L3 (`name`, `short_name`) | `Vaultline` / `Vaultline` | `Subern` / `Subern` | Part 4 |
| `admin.html` | L6 (`<title>`) | `Vaultline — Admin Usage Totals` | `Subern — Admin Usage Totals` | Part 4 |
| `design.html` | L6 (`<title>`), L59 (header label) | `Vaultline — Design System`, `VAULTLINE // SYSTEM SPECIFICATION 01` | `Subern — Design System`, `SUBERN // SYSTEM SPECIFICATION 01` | Part 4 |
| `contact.html` | L6 (`<title>`), L11 (back button) | `Vaultline — Contact`, `Back to Vaultline` | `Subern — Contact`, `Back to Subern` | Part 7 |
| `delete-account.html` | L6, L11, L15 | `Delete Account — Vaultline`, `Back to Vaultline`, `Deleting your Vaultline account...` | `Delete Account — Subern`, `Back to Subern`, `Deleting your Subern account...` | Part 7 |
| `emergency-kit.html` | L6, L17 | `Vaultline — Emergency Kit`, `Back to Vaultline` | `Subern — Emergency Kit`, `Back to Subern` | Part 7 |
| `help.html` | L6, L11, L36, L37, L49, L67 | `Vaultline` user copy & `Desktop\Vaultline Photos` | `Subern` user copy & `Desktop\Subern Photos` | Part 5 / 7 |
| `privacy.html` | L6, L11, L14 | `Vaultline — Privacy Policy`, `Back to Vaultline`, `Vaultline cannot see your photos...` | `Subern — Privacy Policy`, `Back to Subern`, `Subern cannot see your photos...` (retain `"DRAFT, must be reviewed by a lawyer"`) | Part 7 |
| `setup-laptop.html` | L6, L11, L17, L18, L35, L36 | `Set up your laptop — Vaultline`, `Back to Vaultline`, `Install Vaultline...`, `Leave Vaultline running...` | `Set up your laptop — Subern`, `Back to Subern`, `Install Subern...`, `Leave Subern running...` | Part 5 / 7 |
| `terms.html` | L6, L11 | `Vaultline — Terms of Service`, `Back to Vaultline` | `Subern — Terms of Service`, `Back to Subern` (retain `"DRAFT, must be reviewed by a lawyer"`) | Part 7 |

### 1.2 Web JS User-Facing Strings & Error Messages
| File | Line(s) / Symbol | Old | New | Part |
|---|---|---|---|---|
| `src/account.js` | L27 (`new laptop` notice body) | `...signed into your Vaultline account.` | `...signed into your Subern account.` | Part 4 |
| `src/accountDeletion.js` | L116 (receipt `app`) | `app: 'Vaultline'` | `app: 'Subern'` | Part 4 |
| `src/appShell.js` | L665 (`navigator.share` title) | `title: 'Vaultline Photos'` | `title: 'Subern Photos'` | Part 4 |
| `src/appShell.js` | L692 (fallback download filename) | `'vaultline-photo.jpg'` | `'subern-photo.jpg'` | Part 4 |
| `src/appShell.js` | L1666 (feedback mail body) | `Feedback for Vaultline Beta...` | `Feedback for Subern Beta...` | Part 4 |
| `src/autoBackup.js` | L6, L10, L14, L18, L22 (OEM battery steps) | `...Vaultline...` (Xiaomi, Samsung, Oppo/Realme, Vivo, OnePlus) | `...Subern...` | Part 4 |
| `src/crypto.js` | L275, L322, L410, L486, L502, L784, L792, L820 | `This file is not a valid Vaultline encrypted ...` / `...valid Vaultline encrypted metadata.` | `This file is not a valid Subern encrypted ...` / `...valid Subern encrypted metadata.` | Part 2 |
| `src/devices.js` | L34 (offline laptop message) | `...Turn on the Vaultline Laptop app...` | `...Turn on the Subern Laptop app...` | Part 4 |
| `src/familyUi.js` | L253 (family invite message) | `Join our family on Vaultline. Open Vaultline...` | `Join our family on Subern. Open Subern...` | Part 4 |
| `src/notifications.js` | L42 (`new Notification` title) | `new Notification('Vaultline', ...)` | `new Notification('Subern', ...)` | Part 4 |
| `src/securityAuth.js` | L44 (`rp.name`) | `rp: { name: 'Vaultline' }` | `rp: { name: 'Subern' }` | Part 4 |

### 1.3 Android & iOS User-Visible Labels
| File | Line(s) / Symbol | Old | New | Part |
|---|---|---|---|---|
| `capacitor.config.json` | L3 (`appName`) | `"Vaultline"` | `"Subern"` | Part 3 |
| `android/app/src/main/assets/capacitor.config.json` | L3 (`appName`) | `"Vaultline"` | `"Subern"` (via `cap sync android`) | Part 3 |
| `android/app/src/main/AndroidManifest.xml` | L38 (`ShareReceiverActivity` label) | `"Send to Vaultline"` | `"Send to Subern"` | Part 3 |
| `android/app/src/main/res/values/strings.xml` | L3 (`app_name`) | `Vaultline` | `Subern` | Part 3 |
| `android/app/src/main/res/values/strings.xml` | L4 (`title_activity_main`) | `Vaultline` | `Subern` | Part 3 |
| `android/app/src/main/res/values/strings.xml` | L8 (`shortcut_send_photos_long`) | `Send photos to Vaultline` | `Send photos to Subern` | Part 3 |
| `android/app/src/main/java/com/vaultline/app/AutoBackupWorker.kt` | L59 (notification title) | `.setContentTitle("Vaultline")` | `.setContentTitle("Subern")` | Part 3 |
| `android/app/src/main/java/com/vaultline/app/MainActivity.java` | L57 (shortcut long label) | `.setLongLabel("Send to laptop with Vaultline")` | `.setLongLabel("Send to laptop with Subern")` | Part 3 |
| `android/app/src/main/java/com/vaultline/app/ShareReceiverActivity.kt` | L180, L186, L297 | `"Open Vaultline to sign in"`, `"Open Vaultline"`, `"Unlock Vaultline"` | `"Open Subern to sign in"`, `"Open Subern"`, `"Unlock Subern"` | Part 3 |
| `android/app/src/main/java/com/vaultline/app/ShareUploadService.kt` | L126, L135 | `"Vaultline Share Uploads"`, `"Vaultline"` | `"Subern Share Uploads"`, `"Subern"` | Part 3 |
| `ios/App/App/capacitor.config.json` | L3 (`appName`) | `"Vaultline"` | `"Subern"` | Part 3 |
| `ios/App/App/Info.plist` | L8 (`CFBundleDisplayName`) | `Vaultline` | `Subern` | Part 3 |

### 1.4 Laptop App (`host-app`) User-Visible Text
| File | Line(s) / Symbol | Old | New | Part |
|---|---|---|---|---|
| `host-app/index.html` | L6, L123, L142 | `<title>Vaultline Laptop</title>`, `aria-label="Vaultline Laptop Sphere"`, `<h1>Vaultline Laptop</h1>` | `<title>Subern Laptop</title>`, `aria-label="Subern Laptop Sphere"`, `<h1>Subern Laptop</h1>` | Part 5 |
| `host-app/main.js` | L222 (BrowserWindow `title`) | `'Vaultline Laptop'` | `'Subern Laptop'` | Part 5 |
| `host-app/main.js` | L267 (`tray.setToolTip`) | `` `Vaultline Laptop — ${health.label}` `` | `` `Subern Laptop — ${health.label}` `` | Part 5 |
| `host-app/main.js` | L273, L287 (tray menu items) | `'Open Vaultline Laptop'`, `'Quit Vaultline Laptop'` | `'Open Subern Laptop'`, `'Quit Subern Laptop'` | Part 5 |
| `host-app/main.js` | L544 (folder picker dialog title) | `'Choose Vaultline Storage Folder'` | `'Choose Subern Storage Folder'` | Part 5 |

---

## 2. `identifier`

### 2.1 Package Names, App IDs, Native Folders & Build Configs
| File / Path | Line(s) / Symbol | Old | New | Part |
|---|---|---|---|---|
| `package.json` | L2 (`name`) | `"vaultline"` | `"subern"` | Part 7 |
| `package-lock.json` | L2, L8 (`name`) | `"vaultline"` | `"subern"` | Part 7 |
| `capacitor.config.json` | L2 (`appId`) | `"com.vaultline.app"` | `"com.subern.app"` | Part 3 |
| `android/app/build.gradle` | L11 (`namespace`), L14 (`applicationId`) | `"com.vaultline.app"` | `"com.subern.app"` (also bump `versionCode` `1 -> 2`, keep `versionName "0.1.0"`) | Part 3 |
| `android/app/proguard-rules.pro` | L1–L2 | `# Keep Vaultline...`, `-keep class com.vaultline.app.** { *; }` | `# Keep Subern...`, `-keep class com.subern.app.** { *; }` | Part 3 |
| `android/app/src/main/assets/capacitor.config.json` | L2 (`appId`) | `"com.vaultline.app"` | `"com.subern.app"` | Part 3 |
| `android/app/src/main/AndroidManifest.xml` | L39 (`ShareReceiverActivity` theme) | `@style/Theme.Vaultline.ShareSheet` | `@style/Theme.Subern.ShareSheet` | Part 3 |
| `android/app/src/main/res/values/styles.xml` | L26 (`style name`) | `Theme.Vaultline.ShareSheet` | `Theme.Subern.ShareSheet` | Part 3 |
| `android/app/src/main/res/values/strings.xml` | L5–L6 (`package_name`, `custom_url_scheme`) | `com.vaultline.app` | `com.subern.app` | Part 3 |
| `android/app/src/main/res/xml/shortcuts.xml` | L10–L12, L23–L25, L28, L31 | `com.vaultline.app.*` actions, targetPackage, targetClass, category | `com.subern.app.*` | Part 3 |
| `android/app/src/main/java/com/vaultline/app/` | Folder + 8 files (`AutoBackupWorker.kt`, `BackupTileService.kt`, `BiometricPlugin.java`, `BootReceiver.kt`, `MainActivity.java`, `PhotoLibraryPlugin.kt`, `ShareReceiverActivity.kt`, `ShareUploadService.kt`) | `package com.vaultline.app` in `com/vaultline/app/` | Move to `android/app/src/main/java/com/subern/app/`, `package com.subern.app` | Part 3 |
| `android/app/src/main/java/com/vaultline/app/MainActivity.java` | L52, L72 | `"com.vaultline.app.category.SEND_TO_LAPTOP"`, `"com.vaultline.app.ACTION_BACKUP_NOW"` | `"com.subern.app.category.SEND_TO_LAPTOP"`, `"com.subern.app.ACTION_BACKUP_NOW"` | Part 3 |
| `android/app/src/main/java/com/vaultline/app/ShareUploadService.kt` | L26 (`ACTION_START_SHARE_UPLOAD`) | `"com.vaultline.app.START_SHARE_UPLOAD"` | `"com.subern.app.START_SHARE_UPLOAD"` | Part 3 |
| `ios/App/App/capacitor.config.json` | L2 (`appId`) | `"com.vaultline.app"` | `"com.subern.app"` | Part 3 |
| `ios/App/App.xcodeproj/project.pbxproj` | L304, L325 (`PRODUCT_BUNDLE_IDENTIFIER`) | `com.vaultline.app` | `com.subern.app` | Part 3 |

### 2.2 Laptop App (`host-app`), Worker, Web Channels, SQL Helpers & Tests
| File | Line(s) / Symbol | Old | New | Part |
|---|---|---|---|---|
| `host-app/package.json` | L2, L5, L13, L14 | `"vaultline-host-app"`, `"Vaultline desktop host app..."`, `"com.vaultline.host"`, `"Vaultline Laptop"` | `"subern-host-app"`, `"Subern desktop host app..."`, `"com.subern.host"`, `"Subern Laptop"` (+ update NSIS artifact/update feed names, protocol `subern`) | Part 5 |
| `host-app/package-lock.json` | L2, L8 (`name`) | `"vaultline-host-app"` | `"subern-host-app"` | Part 5 |
| `host-app/test/importEngine.test.js` | L19–L20 (`mkdtempSync` prefix) | `'vaultline-src-'`, `'vaultline-lib-'` | `'subern-src-'`, `'subern-lib-'` | Part 5 |
| `host-app/test/syncEngine.test.js` | L18, L66 (`mkdtempSync` prefix) | `'vaultline-host-'`, `'vaultline-host-bad-'` | `'subern-host-'`, `'subern-host-bad-'` | Part 5 |
| `worker/wrangler.toml` | L1 (`name`) | `"vaultline-r2-worker"` | `"subern-storage"` | Part 6 |
| `src/devices.js` | L319 (`qrPayload.app`) | `app: 'vaultline'` | `app: 'subern'` | Part 4 |
| `src/devices.js` | L566 (Realtime channel) | `'vaultline_host_commands'` | `'subern_host_commands'` | Part 4 |
| `src/main.js` | L1414 (Realtime channel) | `'vaultline_host_commands'` | `'subern_host_commands'` | Part 4 |
| `src/familyUi.js` | L561 (Realtime channel) | `'vaultline-family-live'` | `'subern-family-live'` | Part 4 |
| `src/perfMonitor.js` | L2 (JSDoc comment) | `Vaultline` | `Subern` | Part 4 |
| `src/vaultDoorScene.js` | L5, L296, L395 (comments) | `Vaultline` | `Subern` | Part 4 |
| `host-app/exportTool.js` | L51 (comment) | `Vaultline` | `Subern` | Part 5 |
| `supabase/schema.sql` | L1, L161, L183, L217, L234 | Comment + internal helper `is_vaultline_admin()` | Comment + `is_subern_admin()` (see Edge Case Note §7.3) | Part 6 |
| `FAMILY_SETUP.sql` & `supabase/migrations/20261221000001_family_real_backend.sql` | L2, L210, L231, L324, L329, L338, L404–L405, L424, L452, L618–L619, L636, L661 | Header comment + internal helpers `is_vaultline_admin()`, `normalize_vaultline_code()`, `hash_vaultline_code()` | Header + `is_subern_admin()`, `normalize_subern_code()`, `hash_subern_code()` (see §7.3) | Part 6 |
| `tests/dailyUse.test.js` | L77, L91 (`mkdtempSync` prefix) | `'vaultline-daily-'`, `'vaultline-crash-'` | `'subern-daily-'`, `'subern-crash-'` | Part 5 |
| `tests/familyHub.test.js` | L48, L166 (`mkdtempSync` prefix) | `'vaultline-fam-'`, `'vaultline-scan-'` | `'subern-fam-'`, `'subern-scan-'` | Part 5 |
| `tests/launchReady.test.js` | L60–L62, L81 | `com/vaultline/app/` paths, `Open Vaultline to sign in`, `is_vaultline_admin` | `com/subern/app/` paths, `Open Subern to sign in` (Part 3); `is_subern_admin` (Part 6) | Part 3 / 6 |
| `scripts/e2e-real-auth.mjs` | L43 (log banner) | `VAULTLINE LIVE AUTH...` | `SUBERN LIVE AUTH...` | Part 6 |
| `scripts/e2e-real-family.mjs` | L66 (log banner) | `VAULTLINE LIVE 3-ACCOUNT...` | `SUBERN LIVE 3-ACCOUNT...` | Part 6 |
| `scripts/release-check.mjs` | L5, L82 (log banner & allowlist comment) | `VAULTLINE RELEASE GATE`, `except Vaultline` | `SUBERN RELEASE GATE`, `except Subern` | Part 6 |

---

## 3. `storage key`

### 3.1 Browser `localStorage` Keys (37 keys — one-time idempotent copy + delete via `src/storageMigration.js` in Part 4)
| File | Line(s) / Symbol | Old Key | New Key |
|---|---|---|---|
| `admin.html` | L19–L20 | `vaultline_usage_v1` | `subern_usage_v1` |
| `help.html` | L89 | `vaultline_devices_server_v1` | `subern_devices_server_v1` |
| `src/account.js` | L38 (`STORAGE_KEY`) | `vaultline_accounts_v1` | `subern_accounts_v1` |
| `src/appShell.js` | L98 (`DEST_STORAGE_KEY`) | `vaultline_storage_dest_v1` | `subern_storage_dest_v1` |
| `src/appShell.js` | L99 (`DEST_CHOSEN_KEY`) | `vaultline_storage_dest_chosen_v1` | `subern_storage_dest_chosen_v1` |
| `src/appShell.js` | L100 (`DEVICE_ID_KEY`) | `vaultline_this_device_id_v1` | `subern_this_device_id_v1` |
| `src/appShell.js` | L211 | `vaultline_min_supported_version` | `subern_min_supported_version` |
| `src/appShell.js` | L374, L381 | `vaultline_account_salt_v3` | `subern_account_salt_v3` |
| `src/appShell.js` | L1044 (`PHRASE_CACHE_KEY`) | `vaultline_my_12_keys_v1` | `subern_my_12_keys_v1` |
| `src/autoBackup.js` | L1 (`AUTO_BACKUP_KEY`) | `vaultline_autobackup_settings_v1` | `subern_autobackup_settings_v1` |
| `src/bigImport.js` | L4 (`CHECKPOINT_KEY`) | `vaultline_big_import_checkpoint_v1` | `subern_big_import_checkpoint_v1` |
| `src/cleanupPage.js` | L11, L17 | `vaultline_cleanup_index_v1` | `subern_cleanup_index_v1` |
| `src/crashReporter.js` | L7 (`OPT_IN_KEY`) | `vaultline_crash_reports_enabled_v1` | `subern_crash_reports_enabled_v1` |
| `src/crypto.js` | L24, L25, L34 | `vaultline_flag_legacy_crypto` | `subern_flag_legacy_crypto` |
| `src/devices.js` | L51 (`LOCAL_DEVICE_KEY`) | `vaultline_this_device_v1` | `subern_this_device_v1` |
| `src/devices.js` | L52 (`SERVER_DEVICES_KEY`) | `vaultline_devices_server_v1` | `subern_devices_server_v1` |
| `src/devices.js` | L112 (`CAP_STORAGE_KEY`) | `vaultline_recent_cap_gb_v1` | `subern_recent_cap_gb_v1` |
| `src/devices.js` | L420, L426 | `vaultline_notif_prefs_v1` | `subern_notif_prefs_v1` |
| `src/familyBackend.js` | L50 (`KEY`) | `vaultline_member_box_kp_v1` | `subern_member_box_kp_v1` |
| `src/familyUi.js` | L34, L44 | `vaultline_group_raw_keys_v1` | `subern_group_raw_keys_v1` |
| `src/home.js` | L40 | `vaultline_devices_server_v1` | `subern_devices_server_v1` |
| `src/main.js` | L162, L168 | `vaultline_fetch_requests_v1` | `subern_fetch_requests_v1` |
| `src/main.js` | L174, L1404 | `vaultline_devices_server_v1` | `subern_devices_server_v1` |
| `src/main.js` | L1395, L1397 | `vaultline_shares_v1` | `subern_shares_v1` |
| `src/milestones.js` | L19 (`MILESTONE_DAILY_KEY`) | `vaultline_milestones_daily_v1` | `subern_milestones_daily_v1` |
| `src/onboarding.js` | L1–L4 | `vaultline_onboarding_done_v1`, `vaultline_first_run_at_v1`, `vaultline_last_keys_check_v1`, `vaultline_test_restore_passed_v1` | `subern_onboarding_done_v1`, `subern_first_run_at_v1`, `subern_last_keys_check_v1`, `subern_test_restore_passed_v1` |
| `src/shareViewer.js` | L17 | `vaultline_shares_v1` | `subern_shares_v1` |
| `src/theme.js` | L4–L5 (`THEME_KEY`, `APPEARANCE_KEY`) | `vaultline_theme_v1`, `vaultline_appearance_v1` | `subern_theme_v1`, `subern_appearance_v1` |
| `src/transferCommands.js` | L3–L4 (`TRANSFER_QUEUE_KEY`, `TRANSFER_STATUS_KEY`) | `vaultline_laptop_transfer_requests_v1`, `vaultline_laptop_transfer_status_v1` | `subern_laptop_transfer_requests_v1`, `subern_laptop_transfer_status_v1` |
| `src/vaultAudio.js` | L15–L16 (`SOUND_ENABLED_KEY`, `HAPTICS_ENABLED_KEY`) | `vaultline_vault_sound_v2`, `vaultline_vault_haptics_v1` | `subern_vault_sound_v2`, `subern_vault_haptics_v1` |
| `src/vaultCapability.js` | L9–L10 (`DETECTED_TIER_KEY`, `OVERRIDE_TIER_KEY`) | `vaultline_vault3d_detected_tier_v1`, `vaultline_vault3d_tier_override_v1` | `subern_vault3d_detected_tier_v1`, `subern_vault3d_tier_override_v1` |
| `src/vaultOpeningController.js` | L28–L30 | `vaultline_vault_launch_count_v1`, `vaultline_vault_last_active_ms_v1`, `vaultline_opening_anim_setting_v1` | `subern_vault_launch_count_v1`, `subern_vault_last_active_ms_v1`, `subern_opening_anim_setting_v1` |

### 3.2 Browser `sessionStorage`, `IndexedDB` & `CacheStorage` (migrated via `src/storageMigration.js` in Part 4)
| File | Line(s) / Symbol | Old | New |
|---|---|---|---|
| `src/appShell.js` | L96 (`GUEST_SKIP_KEY`, `sessionStorage`) | `vaultline_guest_skip_v1` | `subern_guest_skip_v1` |
| `src/main.js` | L876, L920, L1345 (`sessionStorage`) | `vaultline_session_unlock_v1` | `subern_session_unlock_v1` |
| `src/queueStorage.js` | L1 (`DB_NAME`, IndexedDB) | `vaultline_db_v1` | `subern_db_v1` |
| `src/deviceKeyStore.js` | L6 (`DB_NAME`, IndexedDB) | `vaultline_keystore_v1` | `subern_keystore_v1` |
| `CacheStorage` (runtime) | any cache starting with `vaultline_` | `vaultline_*` | `subern_*` (copied & old deleted if present) |

### 3.3 Android Native Storage, Keystore, WorkManager & Notification Channels (Part 3)
| File | Line(s) / Symbol | Old | New |
|---|---|---|---|
| `android/.../AutoBackupWorker.kt` | L52 (`channelId`) | `"vaultline_backup_channel"` | `"subern_backup_channel"` |
| `android/.../AutoBackupWorker.kt` | L74 (`PREFS`) | `"vaultline_autobackup_prefs"` | `"subern_autobackup_prefs"` |
| `android/.../AutoBackupWorker.kt` | L76–L78 (`PERIODIC_WORK`, `TRIGGER_WORK`, `IMMEDIATE_WORK`) | `"vaultline_daily_catchup"`, `"vaultline_mediastore_trigger"`, `"vaultline_immediate_backup"` | `"subern_daily_catchup"`, `"subern_mediastore_trigger"`, `"subern_immediate_backup"` |
| `android/.../BiometricPlugin.java` | L26 (`KEY_ALIAS`), L27 (`PREFS_NAME`) | `"vaultline_biometric_key_v1"`, `"vaultline_bio_prefs"` | `"subern_biometric_key_v1"`, `"subern_bio_prefs"` |
| `android/.../MainActivity.java` | L34 (SharedPreferences) | `"vaultline_native_crash"` | `"subern_native_crash"` |
| `android/.../ShareReceiverActivity.kt` | L48, L218 (SharedPreferences) | `"vaultline_share_prefs"` | `"subern_share_prefs"` |
| `android/.../ShareUploadService.kt` | L30 (`CHANNEL_ID`), L68 (SharedPreferences) | `"vaultline_share_upload"`, `"vaultline_dedupe_hashes"` | `"subern_share_upload"`, `"subern_dedupe_hashes"` |

### 3.4 Laptop App (`host-app`) Folders & Config Storage (Part 5)
| File | Line(s) / Symbol | Old | New |
|---|---|---|---|
| `host-app/main.js` | `app.getPath('userData')` (driven by `package.json` `name`/`productName`) | `%APPDATA%\vaultline-host-app` / `Vaultline Laptop` / `Vaultline` | `%APPDATA%\subern-host-app` (or `Subern Laptop`), with one-time copy of `host-config.json`, `host-session.enc`, `host-sign-key.enc` |
| `host-app/main.js` | L148 (default desktop photos folder) | `Desktop\Vaultline Photos` | `Desktop\Subern Photos` (with safe migration of `cfg.storageFolder` when empty or renameable) |

---

## 4. `URL`

| File | Line(s) / Symbol | Old | New | Part |
|---|---|---|---|---|
| `.env.example` | L5 (example worker URL comment) | `https://vaultline-r2-worker.your-subdomain.workers.dev` | `VITE_STORAGE_API_URL=`, `VITE_APP_BASE_URL=`, `STORAGE_API_URL=`, `APP_BASE_URL=`, `ALLOWED_ORIGINS=` | Part 6 |
| `delete-account.html` | L32 (`WORKER_URL`) | `import.meta.env?.VITE_WORKER_URL \|\| 'https://vaultline-r2-worker.gamegroveparam.workers.dev'` | Read from `src/config.js` (`getStorageApiUrl()`), no hardcoded URL | Part 6 |
| `src/accountDeletion.js` | L8 (`workerUrl` default) | `... \|\| 'https://vaultline-r2-worker.gamegroveparam.workers.dev'` | `getStorageApiUrl()` from `src/config.js` (graceful error when unset) | Part 6 |
| `src/appShell.js` | L95 (`WORKER_BASE_URL`) | `... : 'https://vaultline-r2-worker.gamegroveparam.workers.dev'` | `getStorageApiUrl()` from `src/config.js` | Part 6 |
| `src/familyBackend.js` | L101 (`workerUrl` default) | `... \|\| 'https://vaultline-r2-worker.gamegroveparam.workers.dev'` | `getStorageApiUrl()` from `src/config.js` | Part 6 |
| `host-app/main.js` | L36 (`WORKER_URL`) | `process.env.VITE_WORKER_URL \|\| 'https://vaultline-r2-worker.gamegroveparam.workers.dev'` | Read `STORAGE_API_URL` / `VITE_STORAGE_API_URL` / `VITE_WORKER_URL` / config; fail gracefully if unset | Part 6 |
| `src/sharing.js` | L14 (`baseUrl` default) | `'https://vaultline.app/share.html'` | `getAppBaseUrl() ? `${getAppBaseUrl()}/share.html` : '/share.html'` | Part 6 |
| `src/appUpdate.js` | L5 (`PLAY_STORE_URL`) | `'https://play.google.com/store/apps/details?id=com.vaultline.app'` | `'https://play.google.com/store/apps/details?id=com.subern.app'` | Part 4 / 6 |
| `src/appShell.js` | L1667 (`mailto:`) | `mailto:support@vaultline.app?subject=Vaultline%20Beta%20Feedback...` | `mailto:support@subern.app?subject=Subern%20Beta%20Feedback...` | Part 4 / 7 |
| `help.html` | L77–L78 (`mailto:` & `wa.me`) | `mailto:support@vaultline.app?subject=Vaultline...`, `https://wa.me/?text=Vaultline...` | `mailto:support@subern.app?subject=Subern...`, `https://wa.me/?text=Subern...` | Part 7 |
| `scripts/e2e-real-auth.mjs` | L56 (test email domain) | `@vaultline.test` | `@subern.test` | Part 6 |
| `scripts/e2e-real-family.mjs` | L45 (test email domain) | `@vaultline.test` | `@subern.test` | Part 6 |

---

## 5. `document`

| File | Matched Lines | Old -> New | Part |
|---|---|---|---|
| `ASSETS.md` | L1, L3 | `# Vaultline ...` -> `# Subern ...` | Part 7 |
| `AUDIT.md` | L1, L3, L12, L13, L16 | `Vaultline` -> `Subern` (note historical/legacy key names cleanly without leaving raw banned brand references) | Part 7 |
| `DAILY_USE_REPORT.md` | Report title/text | `Vaultline` -> `Subern` | Part 7 |
| `DESIGN.md` | L1 | `# Vaultline Design System` -> `# Subern Design System` | Part 7 |
| `FAMILY_REPORT.md` | Report title/text | `Vaultline` -> `Subern` | Part 7 |
| `FAMILY_TEST_REPORT.md` | L1, L6, L43, L45, L69, L73, L79, L82, L85 | `Vaultline` & hardcoded worker URL -> `Subern` & config placeholder `<STORAGE_API_URL>` | Part 6 / 7 |
| `HANDOFF.md` | L1, L4–L8 | `# Vaultline Hand-Off Guide` & `Desktop/Vaultline/...` links -> `# Subern Hand-Off Guide` & relative repo links | Part 7 |
| `LAUNCH_READY_REPORT.md` | L1, L9 | `Vaultline` -> `Subern` | Part 7 |
| `MOONLITT_SPEC.md` | L1, L3 | `Vaultline` -> `Subern` | Part 7 |
| `OVERHAUL_TEST_REPORT.md` | L1 | `Vaultline` -> `Subern` | Part 7 |
| `PERFORMANCE_REPORT.md` | L1 | `Vaultline` -> `Subern` | Part 7 |
| `POLISH_REPORT.md` | L1 | `Vaultline` -> `Subern` | Part 7 |
| `PROGRESS.md` | L1, L7, L65, L89, L126, L178, L185, L190 + history | Update top title/references & `## Subern Rename Progress` in Part 1–7; sanitize historical references by Part 7 | Part 1–7 |
| `SECURITY_CHANGES.md` | L1 | `Vaultline` -> `Subern` | Part 7 |
| `SETUP_STEPS.md` | L1, L5, L15, L45, L48, L57 | `Vaultline` / `vaultline-r2-worker` -> `Subern` / `subern-storage` + Supabase SMTP/Site URL/Redirect placeholders | Part 6 |
| `SIMPLE_APP_TEST.md` | Report title/text | `Vaultline` -> `Subern` | Part 7 |
| `TEST_REPORT.md` | L1 | `Vaultline` -> `Subern` | Part 7 |
| `THREAT_MODEL.md` | L1, L18, L19 | `Vaultline` -> `Subern` | Part 7 |
| `TRANSFER_TEST_REPORT.md` | L1 | `Vaultline` -> `Subern` | Part 7 |
| `VAULT_JOURNEY_REPORT.md` | L1 | `Vaultline` -> `Subern` | Part 7 |
| `README.md` (new) | — | Create root `README.md` for Subern | Part 7 |
| `RENAME_MANUAL_STEPS.md` (new) | — | Click-by-click manual guide for Cloudflare, Supabase, GitHub, Netlify/Pages, Google Play | Part 6 |
| `crash.log`, `phone_launch.log` | L45–L2197, L24–L39 | **Removed in Part 1** (`git rm crash.log phone_launch.log`) | Part 1 |
| `Vaultline-Release.apk` | binary | **Removed in Part 3** (`git rm Vaultline-Release.apk`) after Subern APKs are built | Part 3 |

---

## 6. `DO-NOT-CHANGE`

These strings, formats, cryptographic labels, database objects, and storage key layouts MUST NOT change because renaming them would break decryption of existing backups, invalidate recovery hashes, or break backend database/R2 compatibility:

### 6.1 File-Format Magic Bytes, KDF Contexts & Key-Check Labels (`src/legacyCrypto.js` in Part 2)
*All constants below will be centralized into `src/legacyCrypto.js` with the comment `"LEGACY: do not rename, it would break decryption"`.*
| File | Line(s) / Symbol | Constant / Value | Rationale |
|---|---|---|---|
| `src/crypto.js` | L7 (`MAGIC_HEADER`) | `'VLT1'` | Legacy single-shot file header magic bytes |
| `src/crypto.js` | L8 (`STREAM_HEADER`) | `'VLT2'` | Legacy 4 MB chunked `secretstream` header magic bytes |
| `src/crypto.js` | L9 (`STREAM_V3_HEADER`) | `'VLT3'` | Current KDF-subkey stream header magic bytes |
| `src/crypto.js` | L10 (`META_HEADER`) | `'VLTM'` | Legacy encrypted metadata header magic bytes |
| `src/crypto.js` | L11 (`META_V3_HEADER`) | `'VLM3'` | Current KDF-subkey encrypted metadata header magic bytes |
| `src/crypto.js` | L12 (`WRAP_HEADER`) | `'VLTW'` | Wrapped master key header magic bytes |
| `src/crypto.js` | L13 (`KEY_CHECK_PLAINTEXT`) | `'VAULTLINE_KEY_OK'` | Exact plaintext encrypted inside `vault_accounts.key_check` for every existing user |
| `src/crypto.js` | L14 (`KEY_CHECK_AAD`) | `'VLT_CHECK'` | Exact AEAD associated data used to verify `vault_accounts.key_check` |
| `src/crypto.js` | L15 (`KDF_CONTEXT_FILE`) | `'VLT3FILE'` | Exact 8-byte libsodium KDF context for `VLT3` file subkey derivation |
| `src/crypto.js` | L16 (`KDF_CONTEXT_META`) | `'VLT3META'` | Exact 8-byte libsodium KDF context for `VLM3` metadata subkey derivation |

### 6.2 Auth & Worker Backend Compatibility Keys / Peppers
| File | Line(s) / Symbol | Constant / Value | Rationale |
|---|---|---|---|
| `src/appShell.js` & `scripts/e2e-real-auth.mjs` | L1002 / L33 | `'vaultline-recovery-auth-v1:'` | Domain-separation prefix for recovery-phrase auth hash stored on server |
| `worker/r2-worker.js` | L5 (`SYSTEM_STATE_KEY`) | `'_system/vaultline_backend_state_v2.json'` | Existing R2 backend state JSON key; renaming would wipe/orphan worker state |
| `worker/r2-worker.js` | L56 | `'vaultline-server-pepper-v2'` | Fallback HMAC pepper for code hashes if `CODE_HMAC_SECRET` is unset |
| `worker/r2-worker.js` | L232 | `'vaultline-hmac-pepper'` | Fallback HMAC pepper in `handleRpc` if env secret is unset |
| `worker/wrangler.toml` & `.env` | `wrangler.toml:11` (`bucket_name`), `.env:7` (`CLOUDFLARE_R2_BUCKET_NAME`) | `'vaultline-vault'` | Existing Cloudflare R2 bucket binding name (see Edge Case Note §7.4) |

### 6.3 Supabase Schema Tables, Columns, Client-Called RPCs & R2 Object Key Patterns
- **Tables & Columns (`supabase/schema.sql`, `FAMILY_SETUP.sql`, `supabase/migrations/20261221000001_family_real_backend.sql`):** `private_server_secrets`, `vault_accounts`, `devices`, `vault_items`, `fetch_requests`, `hubs`, `hub_members`, `hub_invites`, `transfer_commands`, `family_groups`, `family_group_members`, `family_group_codes`, `family_album_items`, `family_laptops`, `family_laptop_codes`, `family_laptop_members`, `join_attempts`, `admin_roles`, `crash_reports`, `app_config` (and all columns).
- **Client/Worker-Called RPCs:** `is_active_group_member`, `generate_unambiguous_code`, `create_family_group`, `create_group_code`, `redeem_group_code`, `approve_group_member`, `decline_group_member`, `remove_group_member`, `leave_group`, `register_family_laptop`, `create_laptop_code`, `redeem_laptop_code`, `approve_laptop_member`, `decline_laptop_member`, `remove_laptop_member`, `leave_family_laptop`, `get_admin_usage_totals`.
- **R2 Object Key Patterns (`worker/r2-worker.js`, `src/`):** `users/<uid>/...`, `groups/<groupId>/...`, `temp/...` — keep identical.

---

## 7. Edge-Case Notes & Excluded Paths

1. **Pre-existing `src/vaultDoorScene.js` diff:** Preserved in Part 1 alongside updating `tests/vaultJourney.test.js:49,51` (`0.92` -> `0.90`, `1.15` -> `1.18`) to match `bolt.userData.retractedRadius = 0.90`.
2. **Tracked obsolete logs & APK:** `crash.log` and `phone_launch.log` removed via `git rm` in Part 1; `Vaultline-Release.apk` removed in Part 3 after Subern APKs build.
3. **Internal SQL helpers (`is_vaultline_admin`, `normalize_vaultline_code`, `hash_vaultline_code`):** Never called directly by client JS/Kotlin/Swift/Worker (only referenced internally inside SQL policies and RPC bodies). Renaming them to `is_subern_admin`, `normalize_subern_code`, `hash_subern_code` in Part 6 (with `DROP POLICY IF EXISTS` guards and optional re-run instructions in `RENAME_MANUAL_STEPS.md`) preserves 100% public RPC compatibility while achieving zero `vaultline` occurrences in repo-wide grep.
4. **`.env`, `.env.test`, `wrangler.toml` `bucket_name`, `.idea/`:**
   - `.env` and `.env.test` are gitignored local secrets; `.env.example` is updated in Part 6 while `.env`/`.env.test` keep local secrets intact (note: `.env:7` has `CLOUDFLARE_R2_BUCKET_NAME=vaultline-vault`).
   - `worker/wrangler.toml:11` (`bucket_name = "vaultline-vault"`): binds to the user's live Cloudflare R2 bucket. In Part 6, either document/parameterize or note in `RENAME_MANUAL_STEPS.md` whether to keep binding to the existing bucket or migrate to a new `subern-vault` bucket (noting the zero-`vaultline`-grep acceptance check).
   - `.idea/Vaultline.iml`, `.idea/modules.xml`, `.idea/workspace.xml`, `android/.idea/workspace.xml` are gitignored local IDE files.
5. **Derived / Generated Folders:** `android/app/src/main/assets/public/` (20 files) and `ios/App/App/public/` are build outputs refreshed automatically by `npm run build` + `npx cap sync` in Part 3 / Part 7. Stale `host-app/dist/` (`Vaultline Laptop Setup 0.1.0.exe`, etc.) is cleaned and rebuilt in Part 5.
6. **Legacy User Data Folder on Desktop:** `C:\Users\Param Turakhia\OneDrive\Desktop\Vaultline Photos` is handled by `migrateLegacyHostData` in `host-app/main.js` (Part 5) so existing non-empty backups are never orphaned.
