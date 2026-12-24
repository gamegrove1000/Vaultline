# Subern Auth, Session, Lock Screen, Email Reset & Joining Test Report (`AUTH_TEST_REPORT.md`)

**Date:** 2026-12-24  
**Branch:** `subagent-Auth--Session---Family-Backend-Specialist-self-98ab2991`  
**Release Bundle Build:** `VITE_RELEASE_BUILD=true npx vite build` — **PASS** (`dist/reset-password.html` included; `design.html`/`admin.html` excluded)  
**Release Gate Static & Security Scans:** **PASS (0 errors)**  
**Automated Auth / Session / Lock / Reset / Welcome / UI Audit / Security / Family Tests:** **22 / 22 PASS**

---

## 1. Automated Verification Matrix

| Part | Scenario | Test / Check | Result |
| --- | --- | --- | --- |
| **Part 1** | One-time legacy `localStorage` mirror migration (upload -> read-back verify -> delete local copy; keeps local copy if read-back fails) | `tests/authSessionAndWelcome.test.js` | **PASS** |
| **Part 1** | Atomic signup (create auth user -> save `vault_accounts` -> read-back verify -> only then show Keys; rollback on failure leaves no half-made session) | `tests/authSessionAndWelcome.test.js` | **PASS** |
| **Part 1** | Zero `localStorage` account mirror writes (`vaultline_accounts_v1`) in `dist/` bundle | `scripts/release-check.mjs` scan | **PASS** |
| **Part 2** | Single Supabase client (`AUTH_STORAGE_KEY = 'subern_auth_session_v1'`, `persistSession: true`, `autoRefreshToken: true`) | `tests/authSessionAndWelcome.test.js` | **PASS** |
| **Part 2** | Initial session gate (`waitForInitialSession()` before login redirect), Capacitor pause/resume `stopAutoRefresh`/`startAutoRefresh` + `ensureFreshSession()` | `tests/authSessionAndWelcome.test.js` | **PASS** |
| **Part 2** | Never signs out on network errors; signs out ONLY on explicit Sign out or server invalid refresh token (`invalid_grant`) | `tests/authSessionAndWelcome.test.js` | **PASS** |
| **Part 2** | Auth event log scrubs all emails, JWTs, and tokens (`Settings > Advanced > Connection check`) | `tests/authSessionAndWelcome.test.js` | **PASS** |
| **Part 3** | Valid session + no master key in memory shows **LOCK** screen (never login screen); missing `vault_accounts` shows 12-Keys repair flow | `tests/authSessionAndWelcome.test.js` | **PASS** |
| **Part 3** | Android `BiometricPlugin.java` uses Android Keystore `setUserAuthenticationRequired(true)` (`BIOMETRIC_STRONG \| DEVICE_CREDENTIAL`) and wraps ONLY the 32-byte master key (never password or plaintext) | `tests/authSessionAndWelcome.test.js` | **PASS** |
| **Part 3** | Background auto-lock defaults to 5 minutes; `Lock now` preserves session & Keystore key while `Sign out` wipes both | `tests/authSessionAndWelcome.test.js` | **PASS** |
| **Part 4** | In-memory `RateLimiter` removed from `src/account.js`; plain error mapping (`invalid_credentials`, `offline`, `email_not_confirmed` + Resend, `rate_limited` + countdown, `server_error` + Send report) + single retry on network failure | `tests/authSessionAndWelcome.test.js` | **PASS** |
| **Part 5** | Forgot password uses `APP_BASE_URL + "/reset-password"`, always shows `"If this email has an account, we sent a link."`, enforces 60s cooldown | `tests/authSessionAndWelcome.test.js` | **PASS** |
| **Part 5** | Hosted `/reset-password` page (`dist/reset-password.html`) validates new password twice + strength check + handles expired/used links with "Send a new link" | Vite release build + `tests/authSessionAndWelcome.test.js` | **PASS** |
| **Part 5** | Branded Subern cream (`#FAF5ED`) & deep red (`#8F2426`) email templates (`supabase/email-templates/reset-password.html`, `confirm-signup.html`) + `EMAIL_SETUP.md` | `tests/authSessionAndWelcome.test.js` | **PASS** |
| **Part 5** | `RECOVERY_DEFAULT = "private"`; Easy Recovery opt-in OFF by default, refuses silent enablement, conditional Privacy Policy paragraph hidden when off, Edge Function `supabase/functions/easy-recovery/index.ts` | `tests/authSessionAndWelcome.test.js` | **PASS** |
| **Part 5** | Atomic password change: versioned `vault_accounts` update + 24h `previous_wrapped_master_key` backup -> `updateUser` -> automatic rollback on `updateUser` failure | `tests/authSessionAndWelcome.test.js` | **PASS** |
| **Part 7–8** | Joining code completion gate, 15s slow-network notice, waiting + Cancel, all failure messages, and reusable `WelcomeMoment` shown once per join | `tests/authSessionAndWelcome.test.js` | **PASS** |
| **UI & Security** | Zero duplicate IDs, all HTML controls wired, zero secrets/service_role keys/in-memory family class/banned jargon in `dist/` | `tests/interactionExhaustive.test.js`, `tests/frontendOverhaul.test.js`, `dist/` scan | **PASS** |

---

## 2. Exact Automated Test Output

```text
✔ Part 1: One-time legacy localStorage mirror migrates, verifies read-back, then deletes local copy (10.6139ms)
✔ Part 1: Atomic signup verifies read-back before returning Keys, and rolls back on failure (713.9119ms)
✔ Part 2: Single session manager waits for getSession, handles Capacitor pause/resume, never signs out on network error, and scrubs auth log (3.5798ms)
✔ Part 3: Locked is NOT signed out, Keystore wraps master key only, background auto-lock defaults to 5 min, and repair flow works (330.2018ms)
✔ Part 4: Clear sign-in errors, single retry on network failure, and no in-memory login lockout (409.9066ms)
✔ Part 5: Email reset cooldown, password strength, atomic password change rollback, Private default & opt-in Easy Recovery (2550.029ms)
✔ Part 8: Joining validation, failure mapping, and WelcomeMoment shown once per join (1.6297ms)
✔ Family Check 1 & 2: Create 4-digit OTP code, whole family joins with same code, owner approves, store in locked folder (71.9811ms)
✔ Family Check 3: Code stops working after expiry and after 5 wrong tries (3.3103ms)
✔ Family Check 4 & 5 & 6: Approval required, keys never sent, and RLS blocks cross-member reads (2.3507ms)
✔ Family Check 7, 8, 9, 10, 11: Quota stop, 2-copy rule, 30-day removal, manual delete flag, and notifications (9.8695ms)
✔ Overhaul Check 1: index.html has zero duplicate HTML IDs (6.5998ms)
✔ Overhaul Check 2: 4 primary routes and repaired family/legacy routes resolve cleanly (1.6961ms)
✔ Overhaul Check 3: Light and dark themes defined in tokens.css and persisted in theme.js (1.6681ms)
✔ Overhaul Check 4: Non-blocking startup attaches router before async runtime init (2.3535ms)
✔ Exhaustive Audit 1: Every button, input, and select with an ID in index.html is wired in appShell.js or familyUi.js (47.7795ms)
✔ Exhaustive Audit 2: Every <a href="/..."> link in index.html points to an existing built page (3.7042ms)
✔ Exhaustive Audit 3: Every modal/sheet and viewer has both open and close wiring (2.1079ms)
✔ Exhaustive Audit 4: CSS has no WebView scroll-locking rules or heavy blur/shadow lag (8.2267ms)
✔ Exhaustive Audit 5: Laptop app (host-app) buttons are all wired in renderer.js (2.0046ms)
✔ Worker rejects unauthenticated requests and path traversal R2 keys (69.0384ms)
✔ Pairing code expires after 5 minutes and wipes sealed key after one use (59.1324ms)
ℹ tests 22 | pass 22 | fail 0

ALL DIST RELEASE-GATE SCANS PASSED (0 errors)
```

---

## 3. Live Supabase E2E Note

In this isolated git worktree, `.env.test` (which holds `SUPABASE_SERVICE_ROLE_KEY` and is gitignored) is intentionally not present. After merging this branch into the main workspace where `.env.test` lives, run:

```powershell
npm.cmd run verify:supabase
npm.cmd run release:check
```

That will execute `scripts/e2e-real-auth.mjs` (including `admin.auth.admin.generateLink({ type: 'recovery' })`, restart -> LOCK screen, Easy Recovery default-OFF, and account deletion) and `scripts/e2e-real-family.mjs` against your live Supabase project and Cloudflare R2 Worker.
