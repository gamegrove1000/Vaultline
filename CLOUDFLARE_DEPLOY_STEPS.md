# Cloudflare Worker Deploy & Secret Rotation Steps (`subern-storage`)

Because the old release APK contained a shared bearer token (`VITE_WORKER_TOKEN`), you MUST rotate/delete the old worker secret in Cloudflare and deploy the updated `worker/r2-worker.js` that verifies every user's Supabase login token.

> **Note on existing test photos:** Only test photos exist right now, and keys now live strictly under `u/<user_id>/...`. Any old test uploads saved under legacy keys will need to be re-uploaded after deploying.

---

## Step 1: Rotate / Remove the Old Shared Secret in Cloudflare Dashboard
1. Open [https://dash.cloudflare.com](https://dash.cloudflare.com) and sign in.
2. In the left sidebar, click **Workers & Pages**.
3. Click your existing worker (previously `vaultline-r2-worker`, or `subern-storage` after rename).
4. Click the **Settings** tab at the top, then click **Variables and Secrets** in the left submenu.
5. Find `WORKER_AUTH_TOKEN` (the old shared secret):
   - Click the **three dots (`...`)** on the right -> **Delete** (the new worker rejects static shared tokens completely).
6. Rotate `CODE_HMAC_SECRET` (used for family invite codes):
   - Click **Edit** next to `CODE_HMAC_SECRET` (or **+ Add** -> **Secret** -> name `CODE_HMAC_SECRET`), paste a fresh random 32+ character string, and click **Deploy / Save**.
7. Confirm `SUPABASE_SERVICE_ROLE_KEY` is still set as an encrypted **Secret** (never in `wrangler.toml` or `.env` with `VITE_`).

---

## Step 2: Deploy the Updated Worker (`subern-storage`)
1. Open a terminal in the project root folder.
2. Sign in to Wrangler (if not already logged in):
   ```powershell
   npx wrangler login
   ```
3. Check `worker/wrangler.toml`:
   - `name = "subern-storage"`
   - `ALLOWED_ORIGINS` includes `https://localhost,capacitor://localhost,http://localhost:5173` plus your real web domain(s).
   - `[[r2_buckets]]` points to your R2 bucket (`VAULT_BUCKET`).
4. Deploy the worker:
   ```powershell
   cd worker
   npx wrangler deploy
   ```
5. Copy the deployed worker URL printed at the end (for example `https://subern-storage.<your-subdomain>.workers.dev`).

---

## Step 3: Update Your App Config (Zero Secrets in the App)
1. In your local `.env` (never committed to Git):
   - **Remove** any `VITE_WORKER_TOKEN=...` line completely.
   - Set `VITE_WORKER_URL=https://subern-storage.<your-subdomain>.workers.dev`.
2. Rebuild and verify:
   ```powershell
   npm.cmd run release:check
   ```
3. Run the worker auth verification script:
   ```powershell
   node scripts/verify-worker-auth.mjs
   ```
4. In the Android app, open **Settings > Advanced > Connection check** and tap **Run upload check (256 KB)** — it should report `PASS · HTTP 200 (verified & deleted)`.
