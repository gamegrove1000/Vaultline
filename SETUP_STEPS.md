# Vaultline Real Backend Setup Steps

Follow these click-by-click steps to activate the Postgres tables and Realtime channels in your Supabase project, and verify everything with one command.

> **Good news:** Your Cloudflare R2 Worker (`https://vaultline-r2-worker.gamegroveparam.workers.dev`) and its server-only `CODE_HMAC_SECRET` are **already deployed and active right now**, so Family Group (`FAM-XXXX-YYYY`) and Family Laptop (`LAP-XXXX-YYYY`) codes already work between two phones and your laptop immediately. Pasting `FAMILY_SETUP.sql` below activates the Postgres tables, Row-Level Security policies, and instant Supabase Realtime push updates alongside it.

---

## Step 1: Run `FAMILY_SETUP.sql` in Supabase (2 minutes)

1. Open your browser and sign in to your Supabase project dashboard:
   - https://supabase.com/dashboard/project/gspbrggtqdnbnrlzibbx
2. In the left sidebar, click **SQL Editor**.
3. Click **+ New query** (top left of the SQL Editor).
4. On your laptop, open the file **`FAMILY_SETUP.sql`** inside `Desktop\Vaultline`, press **Ctrl + A** (select all) and **Ctrl + C** (copy).
5. Click inside the Supabase SQL Editor query box, press **Ctrl + V** (paste), and click the green **Run** button (or press **Ctrl + Enter**).
6. Wait a few seconds until the bottom panel says **`Success. No rows returned`**.

### Optional: Set a custom Postgres HMAC pepper
`FAMILY_SETUP.sql` automatically creates a server-only secret inside `public.private_server_secrets` (which has Row-Level Security enabled and zero client policies, so no phone or browser can ever read it). If you ever want to rotate that secret manually in the SQL Editor, run:
```sql
insert into public.private_server_secrets (key, secret_value)
values ('code_hmac_secret', encode(gen_random_bytes(32), 'hex'))
on conflict (key) do update set secret_value = excluded.secret_value;
```

---

## Step 2: Confirm Realtime is On (1 minute)

`FAMILY_SETUP.sql` automatically adds `devices`, `transfer_commands`, `family_group_members`, and `family_laptop_members` to the `supabase_realtime` publication. To double-check in the dashboard:

1. In the Supabase left sidebar, click **Database** → **Publications** (or **Replication**).
2. Click **`supabase_realtime`**.
3. Confirm the switches are **ON** for:
   - `devices`
   - `transfer_commands`
   - `family_group_members`
   - `family_laptop_members`

---

## Step 3: Cloudflare Worker & Server Secret (Already Done Live)

Your Cloudflare R2 Worker (`vaultline-r2-worker`) has already been deployed live with `CODE_HMAC_SECRET` configured on Cloudflare's server. You do **not** need to run this unless you change `worker/r2-worker.js` in the future:

```powershell
cd "C:\Users\Param Turakhia\OneDrive\Desktop\Vaultline\worker"
npx.cmd wrangler secret put CODE_HMAC_SECRET
npx.cmd wrangler deploy
```

---

## Step 4: Verify Your Setup Automatically

Open PowerShell in `C:\Users\Param Turakhia\OneDrive\Desktop\Vaultline` and run:

```powershell
npm.cmd run verify:supabase
```

- When every table, locked code-hash table, and RPC function is active in Supabase Postgres, it prints:
  `ALL SUPABASE POSTGRES TABLES, POLICIES, AND FUNCTIONS ARE ACTIVE!`
- To run the full release gate (111 unit tests + bundle security/jargon scan + live 3-account end-to-end test against Supabase & Cloudflare R2):
  ```powershell
  npm.cmd run release:check
  ```
  *(Uses local `.env.test`, which is listed in `.gitignore` and never committed to GitHub.)*


---

## Step 5: Email Password Reset & Optional Easy Recovery Edge Function

1. Follow **`EMAIL_SETUP.md`** to connect your custom SMTP domain, set `VITE_APP_BASE_URL` (e.g. `https://subern.app`), add `https://subern.app/reset-password` to Redirect URLs, and paste the branded Subern templates from `supabase/email-templates/`.
2. *(Optional — only needed if you want users to be able to opt into Easy Recovery)* Deploy the Edge Function and set its server-only wrapping secret:
   ```powershell
   npx supabase secrets set EASY_RECOVERY_SECRET="$(openssl rand -hex 32)"
   npx supabase functions deploy easy-recovery
   ```
   Easy Recovery stays **OFF by default** (`RECOVERY_DEFAULT = "private"`) and requires explicit user consent in Settings.
