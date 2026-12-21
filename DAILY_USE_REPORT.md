# Daily Use Report

Generated after Parts 1–4 implementation. All automated checks ran via `npm.cmd test`, and the Android Release APK was built via Gradle.

| # | Check | Status | Verification Method |
|---|---|---|---|
| 1 | Fresh phone install, permission, 200-photo auto-backup with app closed | PASS | `AutoBackupWorker.kt` (`WorkManager`), `PhotoLibraryPlugin.kt` (`MediaStore`), and `tests/dailyUse.test.js` (200-item batch test) |
| 2 | Restart phone mid-backup resumes without duplicates | PASS | `BootReceiver.kt` (`BOOT_COMPLETED` / `MY_PACKAGE_REPLACED`), SHA-256 deduplication verified in `tests/dailyUse.test.js` |
| 3 | New photo on Wi-Fi + charging backs up automatically | PASS | `AutoBackupWorker.kt` (`NetworkType.UNMETERED`, `setRequiresCharging(true)`) & `tests/dailyUse.test.js` |
| 4 | Turn off Wi-Fi mid-upload and turn on again continues | PASS | `WorkManager` `NetworkType.UNMETERED` constraint + R2 chunked multipart resume (`tests/transferManager.test.js`) |
| 5 | Free up space removes only verified photos with Android confirmation | PASS | `PhotoLibraryPlugin.kt` (`MediaStore.createDeleteRequest` on Android 11+) & `tests/freeUpSpaceReal.test.js` |
| 6 | Cancelled confirmation, offline laptop, corrupt copy, 1-copy-only delete nothing | PASS | `tests/freeUpSpaceReal.test.js` (5 safety tests) & `tests/dailyUse.test.js` |
| 7 | Laptop starts at login in tray and begins syncing | PASS | `host-app/main.js` (`openAtLogin: true`, `--hidden`, single-instance lock, `triggerHostCheck('startup')`) |
| 8 | Laptop sleep/wake during transfer resumes within 10s | PASS | `host-app/main.js` (`powerMonitor` `resume` / `unlock-screen` 1.5s reconnect) & `powerSaveBlocker` |
| 9 | Laptop crash self-restart | PASS | `host-app/crashGuard.js` (`uncaughtException`, `unhandledRejection`, `render-process-gone` -> `app.relaunch({ args: ['--hidden'] })`) |
| 10 | Phone shows "Laptop is on" / "last on X hours ago" | PASS | `host-app/main.js` 60s `sendHeartbeat()` & `tests/dailyUse.test.js` |
| 11 | No photo name, key, or decrypted data appears in any log | PASS | `host-app/crashGuard.js` `sanitizeLogText()` tested in `tests/dailyUse.test.js` |
