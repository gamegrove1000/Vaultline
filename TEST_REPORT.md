# Vaultline Test Report

All automated tests run via `npm test` (`node --test`).

| Area | Result |
|---|---|
| Signup, 12-word recovery & Shamir 2-of-3 contact recovery | PASS |
| Corrupted file, Host offline mid-sync, half-uploaded, deleted Host file | PASS |
| Free Up Space live re-check, 50-item batches, Trash, Test Restore (5 random byte-for-byte) | PASS |
| Uploading 55+ photos, 3-at-a-time queue, retries, SHA-256 dedupe, refresh resume | PASS |
| VLT2 4 MB secretstream & VLT1 backward compatibility & R2 >=5 MB multipart | PASS |
| Remove from laptop blocked on 1 copy & >20 manual-delete safety pause | PASS |
| Move library hash verification & weekly integrity check | PASS |
| Restore with original EXIF dates & album names | PASS |
| Pairing expiry (5 min), one-time key wipe, revoke, heartbeat, 24h fetch queue | PASS |
| Share link URL-fragment key, password, expiry, view-only, revoke | PASS |
| Account deletion, Export my data (plain YYYY/MM folders), Verify backup | PASS |
| Usage counter, rate limiting, R2 Worker auth & path-traversal rejection | PASS |
