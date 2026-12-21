# Vaultline Family & Multi-Device Test Report (`FAMILY_TEST_REPORT.md`)

**Date:** 2026-12-21  
**Release Gate Command:** `npm run release:check`  
**Live Supabase Project:** `https://gspbrggtqdnbnrlzibbx.supabase.co`  
**Live Cloudflare R2 Worker:** `https://vaultline-r2-worker.gamegroveparam.workers.dev` (Version `3ed5ad42-2b76-40d6-bd90-5746a5169a62`)  
**Unit Test Suite:** `111 / 111 PASS`  
**Live 3-Account End-to-End Verification:** `PASS (0 failures)`

---

## 1. Automated Verification Matrix

| # | Check | Target | Result |
| --- | --- | --- | --- |
| 1 | No in-memory `FamilyHubService` in `src/` or `dist/` bundle | Bundle Scan | **PASS** |
| 2 | Zero `service_role`, `sb_secret_`, or `CODE_HMAC_SECRET` in `src/` or `dist/` | Bundle Scan | **PASS** |
| 3 | `design.html` and `admin.html` excluded from `VITE_RELEASE_BUILD=true` | Bundle Scan | **PASS** |
| 4 | Single 4-tab SPA (`Home`, `Photos`, `Devices`, `Settings`); 7 legacy pages redirect with zero `<nav>` | Bundle Scan | **PASS** |
| 5 | Zero banned jargon (`vault`, `queue`, `hub`, `hash`, `sha`, `host`, `pairing`, `encrypt`, `argon`, `presigned`, `RLS`) on main screens | Copy Scan | **PASS** |
| 6 | 3 real Supabase accounts (`owner`, `member`, `stranger`) created, signed in, and registered | Live Supabase + Worker | **PASS** |
| 7 | `Connection check` verifies signed-in user, server reachable, cloud storage reachable, and device registered | Live Worker RPC | **PASS** |
| 8 | Family Group code format `FAM-XXXX-YYYY` (unambiguous 31-char alphabet, no `0/O/1/I/L`, HMAC-SHA256 stored) | Live Worker RPC | **PASS** |
| 9 | `"Make a new code"` revokes previous `FAM-` code (`"This code was turned off. Ask for a new one."`) | Live Worker RPC | **PASS** |
| 10 | Typing `LAP-` into Family Group box shows `"That is a laptop code. Use Join a family laptop instead."` | Live Worker RPC | **PASS** |
| 11 | Lowercase & extra spaces (`fam  xxxx  yyyy`) normalise cleanly, enter `pending`, and enforce `max_uses` (`"This code is full. Ask for a new one."`) | Live Worker RPC | **PASS** |
| 12 | Owner approves member and seals group key (`crypto_box_seal`); member unwraps identical 32-byte group key | Live Crypto + RPC | **PASS** |
| 13 | Member uploads encrypted photo to `groups/<groupId>/` in real Cloudflare R2; owner reads it; stranger gets **HTTP 403** | Live Cloudflare R2 | **PASS** |
| 14 | Expired code rejected (`"This code has expired. Ask for a new one."`) | Live Worker RPC | **PASS** |
| 15 | Phone device blocked from creating a `LAP-` Family Laptop code; only signed-in laptop devices can create `LAP-` codes | Live Worker RPC | **PASS** |
| 16 | Typing `FAM-` into Family Laptop box shows `"That is a group code. Use Join a family group instead."` | Live Worker RPC | **PASS** |
| 17 | Phone redeems `LAP-XXXX-YYYY` code, laptop allows phone, and member uploads private `VLT3` encrypted photo to `users/<memberId>/` | Live Cloudflare R2 | **PASS** |
| 18 | Per-member quota limit blocks oversize upload cleanly (`"The family laptop is full. Ask Param to make more room."`) without losing data | Live Worker RPC | **PASS** |
| 19 | Zero-knowledge proof: stranger gets **HTTP 403** on member's private R2 object; laptop owner downloads locked ciphertext for backup and **cannot decrypt** it | Live Crypto + R2 | **PASS** |
| 20 | Removing a group member increments `key_version` and immediately revokes R2 group read/write (**HTTP 403**) | Live Cloudflare R2 | **PASS** |
| 21 | 5 wrong code tries trigger 15-minute lockout (`"Too many tries. Please wait 15 minutes."`) | Live Worker RPC | **PASS** |

---

## 2. Exact Live 3-Account E2E Output (`scripts/e2e-real-family.mjs`)

```text
=== VAULTLINE LIVE 3-ACCOUNT END-TO-END VERIFICATION ===
Target Supabase: https://gspbrggtqdnbnrlzibbx.supabase.co
Target R2 Worker: https://vaultline-r2-worker.gamegroveparam.workers.dev
[PASS] Created & signed in 3 real Supabase accounts: owner (1cc73bf4), member (22e863e1), stranger (10e5ae27)
[PASS] Connection check & live device registration passed
[PASS] Unambiguous FAM- code (FAM-5P2Y-4ZNM) generated & old code revocation verified
[PASS] Wrong-type code (LAP- in group box) shows exact plain-English guidance
[PASS] Code normalisation, pending approval state, and max-uses enforcement verified
[PASS] Owner approved member; member sees active and unwrapped sealed-box group key
[PASS] Real R2 Family Album sharing works for members and blocks strangers (HTTP 403)
[PASS] Expired code rejected with plain-English message
[PASS] Phone device blocked from creating a Family Laptop code
[PASS] Family Laptop code (LAP-4YA8-VPSD) redeemed by phone and allowed by laptop
[PASS] Quota limit, cross-member HTTP 403 isolation, and zero-knowledge owner cannot-decrypt verified
[PASS] Member removal rotates group key_version and immediately revokes R2 access (HTTP 403)
[PASS] 5-attempt lockout verified ("Too many tries. Please wait 15 minutes.")
=== ALL LIVE 3-ACCOUNT END-TO-END CHECKS PASSED ===
[CLEANUP] Deleted 3 temporary test accounts.
[5/5] RELEASE GATE PASSED — safe to build Release APK!
```

---

## 3. Step-by-Step Test on Two Real Phones + Your Laptop

### Test A: Family Group (`FAM-XXXX-YYYY`, Phone → Phone)
1. **On your phone:** Open Vaultline → **Settings** → **Account** → sign in with your email and password.
2. Go to **Devices** → tap **Family** at the top.
3. Under **Family Group**, type a group name (e.g. `Our Family`) and tap **Create family group**, then tap **Get family group code**.
4. You will see a large code like `FAM-5P2Y-4ZNM` (valid 7 days, up to 10 people) with **Copy**, **Share on WhatsApp**, and a QR code.
5. **On your mother's phone:** Open Vaultline → **Settings** → **Account** → create/sign in to her own account (different email!).
6. Go to **Devices** → **Family** → under **Family Group**, tap **Join a family group**, type the `FAM-` code (lowercase or without dashes also works), type `Mom`, and tap **Join**. Her screen says: *"Waiting for Param to allow you."*
7. **On your phone:** Under **Family Group**, you will see *"Mom wants to join"* → tap **Allow**.
8. **Result:** Both phones now show `Our Family (Active)` and can share photos into the **Family Album** while each person's private **My photos** stay completely private.

### Test B: Family Laptop (`LAP-XXXX-YYYY`, Laptop → Each Phone)
1. **On your Windows laptop:** Open the **Vaultline Laptop** app and sign in with your email and password.
2. Under **Connect family phones**, click **Get family laptop code**.
3. Your laptop screen displays a large code starting with **`LAP-`** (for example `LAP-4YA8-VPSD`, valid 24 hours, up to 10 phones).
4. **On your mother's phone (and your phone):** Open Vaultline → **Devices** → **Family** → scroll to **Family Laptop** → tap **Connect to a family laptop**.
5. Type the `LAP-` code shown on the laptop screen and tap **Connect**.
6. **On your laptop:** A request appears (*"Mom wants to connect"*) → click **Allow**.
7. **Result:** Mom's phone now shows *"Connected to family laptop"*. When she taps **Send to laptop**, her locked photos are saved inside `Desktop\Vaultline Photos\Family\Mom\` on your laptop — safely backed up, and unreadable without her own password/keys.
