# Subern Real Backend Setup Steps

Follow these click-by-click steps to configure Supabase (database tables, Realtime channels, branding, and auth URLs) and the `subern-storage` Cloudflare R2 Worker, then verify everything locally.

---

## Step 1: Run `FAMILY_SETUP.sql` in Supabase (2 minutes)

1. Open your browser and sign in to your Supabase project dashboard:
   - https://supabase.com/dashboard/project/gspbrggtqdnbnrlzibbx
2. In the left sidebar, click **SQL Editor**.
3. Click **+ New query** (top left of the SQL Editor).
4. On your laptop, open **`FAMILY_SETUP.sql`** inside your Subern project folder, press **Ctrl + A** (select all) and **Ctrl + C** (copy).
5. Click inside the Supabase SQL Editor query box, press **Ctrl + V** (paste), and click **Run** (or press **Ctrl + Enter**).
6. Wait a few seconds until the bottom panel says **`Success. No rows returned`**.

### Optional: Set a custom Postgres HMAC pepper
`FAMILY_SETUP.sql` automatically creates a server-only secret inside `public.private_server_secrets` (Row-Level Security enabled with zero client policies). To rotate that secret manually in the SQL Editor, run:
```sql
insert into public.private_server_secrets (key, secret_value)
values ('code_hmac_secret', encode(gen_random_bytes(32), 'hex'))
on conflict (key) do update set secret_value = excluded.secret_value;
```

---

## Step 2: Confirm Realtime is On (1 minute)

`FAMILY_SETUP.sql` adds `devices`, `transfer_commands`, `family_group_members`, and `family_laptop_members` to the `supabase_realtime` publication. To double-check in the dashboard:

1. In the Supabase left sidebar, click **Database** → **Publications** (or **Replication**).
2. Click **`supabase_realtime`**.
3. Confirm the switches are **ON** for:
   - `devices`
   - `transfer_commands`
   - `family_group_members`
   - `family_laptop_members`

---

## Step 3: Supabase Project Name, SMTP Sender, Email Templates & Redirect URLs

1. **Project Display Name**: Go to **Project Settings** → **General** and set the project name to **`Subern`**.
2. **SMTP Sender Name**: Go to **Authentication** → **SMTP Settings** and set **Sender name** to **`Subern`** (e.g., sender email `support@subern.app`).
3. **Email Templates**: Go to **Authentication** → **Emails** (or **Email Templates**) and update the brand text across:
   - **Confirm signup**:
     - Subject: `Confirm your Subern account`
     - Body: `Welcome to Subern! Follow this link to confirm your email address: <a href="{{ .ConfirmationURL }}">Confirm your email</a>.`
   - **Reset password**:
     - Subject: `Reset your Subern password`
     - Body: `You requested a password reset for your Subern account. Use this link to choose a new password: <a href="{{ .ConfirmationURL }}">Reset password</a>.`
   - **Magic Link**:
     - Subject: `Your Subern sign-in link`
     - Body: `Use this link to sign in to Subern: <a href="{{ .ConfirmationURL }}">Sign in to Subern</a>.`
   - **Change Email Address**:
     - Subject: `Confirm your new Subern email address`
     - Body: `Follow this link to confirm updating your Subern email address from {{ .Email }} to {{ .NewEmail }}: <a href="{{ .ConfirmationURL }}">Confirm email change</a>.`
4. **URL Configuration**: Go to **Authentication** → **URL Configuration**:
   - **Site URL**: `https://subern.app` (or your Netlify / Cloudflare Pages production URL)
   - **Redirect URLs** (add each placeholder / active URL you use):
     - `https://subern.app/**`
     - `http://localhost:5173/**`
     - `com.subern.app://**`
     - `capacitor://localhost/**`

---

## Step 4: Cloudflare Worker (`subern-storage`) & Environment Config

The Cloudflare Worker configuration lives in `worker/wrangler.toml` with worker name **`subern-storage`**, `APP_BASE_URL`, and `ALLOWED_ORIGINS`.

1. Copy `.env.example` to `.env` (never commit `.env` or `.env.test`), and set:
   - `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`
   - `VITE_STORAGE_API_URL` and `STORAGE_API_URL` (your deployed `https://subern-storage.<your-subdomain>.workers.dev` URL)
   - `VITE_APP_BASE_URL` and `APP_BASE_URL` (your deployed web app URL, e.g. `https://subern.app`)
2. When deploying `worker/` in the future, run inside `worker/`:
   ```powershell
   npx.cmd wrangler secret put CODE_HMAC_SECRET
   npx.cmd wrangler secret put SUPABASE_SERVICE_ROLE_KEY
   npx.cmd wrangler deploy
   ```
   *(See `RENAME_MANUAL_STEPS.md` for full click-by-click Cloudflare dashboard steps.)*

---

## Step 5: Verify Your Setup Automatically

Open PowerShell in your Subern project folder and run:

```powershell
npm.cmd run verify:supabase
```

- When every table, locked code-hash table, and RPC function is active in Supabase Postgres, it prints:
  `ALL SUPABASE POSTGRES TABLES, POLICIES, AND FUNCTIONS ARE ACTIVE!`
- To run the full release gate (unit tests + bundle security/jargon scan + live 3-account end-to-end test against Supabase & Cloudflare R2):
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
