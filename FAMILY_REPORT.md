# Family Storage Report

| # | Check | Status | Verification |
|---|---|---|---|
| 1 | Create code, join, approve, store in locked folder (`Family/<member>/`) | PASS | `tests/familyHub.test.js` + `host-app/familySync.js` |
| 2 | Code works once only; second try fails | PASS | `tests/familyHub.test.js` (`redeemInvite` checks `usedAt`) |
| 3 | Code stops after expiry and after 5 wrong tries | PASS | `tests/familyHub.test.js` (`expiresAt` & `attempts >= 5` + `RateLimiter`) |
| 4 | Joining without approval is impossible even with right code | PASS | `tests/familyHub.test.js` (`status: 'pending'` until `approveMember`) |
| 5 | Owner cannot see member photos; keys never reach hub/server | PASS | `tests/familyHub.test.js` + `canOwnerPreviewMemberFile() === false` |
| 6 | Member cannot read another member's data | PASS | `supabase/schema.sql` RLS + `listMemberItems()` check |
| 7 | Family laptop off leaves photos waiting in cloud with clear message | PASS | `index.html` `#view-family` + `src/notifications.js` |
| 8 | Quota stops new files at limit with clear message and loses nothing | PASS | `tests/familyHub.test.js` (`FAMILY_QUOTA_PRESETS`) |
| 9 | Free up space on member's phone refuses when only 1 copy exists | PASS | `tests/familyHub.test.js` (`canMemberFreeUpSpace`) |
| 10 | Removing member keeps files 30 days, requires confirmations | PASS | `tests/familyHub.test.js` (`THIRTY_DAYS_MS` guard) |
| 11 | Manual deletion in family folder is flagged Missing and re-copied | PASS | `tests/familyHub.test.js` (`scanMemberFolderForMissingFiles`) |
| 12 | Single-person use still works as before | PASS | All 84 existing tests pass alongside Family tests |
