# Vaultline Transfer Test Report

**Test Suite:** `npm.cmd test` (`65 passed, 0 failed, 0 skipped`)
**Automated Verification File:** `tests/transferChecks.test.js`

| # | Check | Status | Verified Behavior |
| :--- | :--- | :--- | :--- |
| 1 | Upload 20 files with Host closed, open Host, confirm transfer starts & completes | **PASS** | `HostTransferManager.enqueueMissing` + `processQueue` downloaded, SHA-256 verified, and confirmed all 20 items (`doneTodayCount === 20`, `failures === 0`). |
| 2 | Cut Wi-Fi mid-download, reconnect, confirm resume without restarting or duplicating | **PASS** | Paused on offline guard at byte 512, resumed from `.part` offset `512` when online returned, and verified final file on disk. |
| 3 | Put laptop to sleep mid-transfer, wake, confirm continuation & `powerSaveBlocker` toggle | **PASS** | `onPowerBlockerChange(true)` engaged during transfer, released on sleep/pause, and `resume()` completed the transfer cleanly. |
| 4 | Press "Transfer to laptop now" with Host online & offline, plus signed device check | **PASS** | Online returns `Transfer started` and dispatches realtime command; offline queues `waiting` with honest offline message; `verifySignedTransferCommand` rejects untrusted/unsigned devices. |
| 5 | Corrupt downloaded file on purpose, confirm SHA-256 failure, retry, never marked confirmed | **PASS** | Rejected corrupt bytes on all retry attempts, `confirmed === 0`, item never moved out of `.part`, recorded in `failures`. |
| 6 | Drive under 5% free space pauses downloads with clear message | **PASS** | `canTransferNow()` paused queue with `"Paused because drive free space is under 5%. Free up disk space to continue."`. |
| 7 | Press "Transfer to laptop now" 10 times quickly, confirm zero duplicates | **PASS** | `requestTransferToLaptop` returned `duplicate_ignored` on all 10 rapid repeat presses for items already in queue. |
| 8 | Confirm no decorative animation remains anywhere | **PASS** | `src/nightSky.js`, `src/motion.js`, and `src/styles/motion.css` deleted; `DESIGN.md` updated to `"No decorative motion"`. |
