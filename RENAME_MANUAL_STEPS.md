# Subern — Manual Cloud & Store Steps

The code, Android app (`com.subern.app`), laptop app (`Subern Laptop`), and worker config (`subern-storage`) have been renamed in the project files. Because we do not deploy automatically from here, follow these click-by-click steps whenever you are ready to update your live accounts.

> **Important:** Do **not** delete your existing R2 storage bucket, Supabase project, or database tables. All encrypted photos, keys, and database schemas remain 100% compatible.

---

## 1. Cloudflare (Workers & Pages + R2)

Cloudflare Workers cannot be renamed in place cleanly from the dashboard; the safest approach is to deploy the new **`subern-storage`** worker pointing to your **existing** R2 bucket and secrets, test it, and only then retire the previous worker.

### A. Copy secrets & deploy `subern-storage`
1. Open the [Cloudflare Dashboard](https://dash.cloudflare.com/) and sign in.
2. In the left sidebar, click **Workers & Pages** → select your **previous R2 worker**.
3. Click **Settings** → **Variables and Secrets**, and note down which secret names are configured (typically `SUPABASE_SERVICE_ROLE_KEY`, `CODE_HMAC_SECRET`, and optionally `WORKER_AUTH_TOKEN`).
4. Click **Settings** → **Bindings**, and note the exact **R2 Bucket name** bound to `VAULT_BUCKET` (your existing encrypted photo bucket).
5. On your computer, open `worker/wrangler.toml` and confirm `bucket_name` under `[[r2_buckets]]` matches that exact existing R2 bucket name in Cloudflare (change `"subern-vault"` in `worker/wrangler.toml` back to your live bucket name if you are keeping your existing bucket).
6. Open PowerShell in `worker/` and add the secrets to the new `subern-storage` worker, then deploy:
   ```powershell
   npx.cmd wrangler secret put SUPABASE_SERVICE_ROLE_KEY
   npx.cmd wrangler secret put CODE_HMAC_SECRET
   npx.cmd wrangler deploy
   ```
   *(You can also set these directly in the Cloudflare Dashboard under **Workers & Pages** → **`subern-storage`** → **Settings** → **Variables and Secrets**.)*

### B. Verify `ALLOWED_ORIGINS` & `APP_BASE_URL`
1. In the Cloudflare Dashboard, open **Workers & Pages** → **`subern-storage`** → **Settings** → **Variables and Secrets**.
2. Confirm these plain-text variables exist (already defined in `worker/wrangler.toml`):
   - `APP_BASE_URL`: your production web URL (e.g. `https://subern.app`)
   - `ALLOWED_ORIGINS`: comma-separated list of allowed web/app origins, for example:
     `https://subern.app,http://localhost:5173,http://localhost:4173,http://localhost,https://localhost,capacitor://localhost`
   - `SUPABASE_URL` and `SUPABASE_ANON_KEY`
3. Note your new worker URL (e.g. `https://subern-storage.<your-subdomain>.workers.dev`). You will paste this into `VITE_STORAGE_API_URL` in Netlify/Cloudflare Pages and your local `.env`.

### C. Update custom domain (if you have one) & retire old worker
1. If your previous worker used a custom domain (for example `api.yourdomain.com`):
   - In the previous worker → **Settings** → **Domains & Routes**, click the `...` menu → **Remove**.
   - In **`subern-storage`** → **Settings** → **Domains & Routes**, click **+ Add** → **Custom Domain**, enter the same domain, and click **Add Custom Domain**.
2. Test signing in and uploading a photo with `subern-storage`. Once everything works, you may optionally delete the previous worker under its **Settings** → **Delete**.

---

## 2. Supabase

### A. Rename project display name
1. Open the [Supabase Dashboard](https://supabase.com/dashboard) and select your project (`gspbrggtqdnbnrlzibbx`).
2. In the left sidebar, click **Project Settings** (gear icon) → **General**.
3. Under **Project name**, type **`Subern`** and click **Save**.

### B. Update SMTP sender name & email templates
1. In the left sidebar, click **Authentication** → **SMTP Settings** (if custom SMTP is enabled).
2. Set **Sender name** to **`Subern`** (and sender email, e.g. `support@subern.app`), then click **Save**.
3. In the left sidebar, click **Authentication** → **Emails** (or **Email Templates**).
4. Update the subject and body brand text to **`Subern`** for each template:
   - **Confirm signup**:
     - Subject: `Confirm your Subern account`
     - Body: `Welcome to Subern! Click here to confirm your email: <a href="{{ .ConfirmationURL }}">Confirm your email</a>`
   - **Reset password**:
     - Subject: `Reset your Subern password`
     - Body: `You requested a password reset for your Subern account. Click here to set a new password: <a href="{{ .ConfirmationURL }}">Reset password</a>`
   - **Magic Link**:
     - Subject: `Your Subern sign-in link`
     - Body: `Click here to sign in to Subern: <a href="{{ .ConfirmationURL }}">Sign in to Subern</a>`
   - **Change Email Address**:
     - Subject: `Confirm your new Subern email address`
     - Body: `Click here to confirm changing your Subern email address: <a href="{{ .ConfirmationURL }}">Confirm email change</a>`
5. Click **Save** after editing each template.

### C. Update URL Configuration
1. Go to **Authentication** → **URL Configuration**.
2. Set **Site URL** to your production web URL (e.g. `https://subern.app`).
3. Under **Redirect URLs**, click **Add URL** and make sure these entries are listed:
   - `https://subern.app/**`
   - `http://localhost:5173/**`
   - `com.subern.app://**`
   - `capacitor://localhost/**`
4. Click **Save**.

### D. Optional: Re-run `FAMILY_SETUP.sql` & clean up old internal SQL helper functions
All tables (`vault_accounts`, `vault_items`, etc.) and client RPCs keep their exact names, so existing data continues working immediately. If you want your Postgres database to also use the renamed internal helper `is_subern_admin` / `normalize_subern_code` / `hash_subern_code`:
1. In the Supabase Dashboard, go to **SQL Editor** → **+ New query**.
2. Paste the contents of `FAMILY_SETUP.sql` and click **Run** (all policies use `DROP POLICY IF EXISTS`, so re-running is safe).
3. Optional cleanup: open **Database** → **Functions** in the sidebar. If any old internal helper functions (`is_<previous_name>_admin`, `normalize_<previous_name>_code`, `hash_<previous_name>_code`) are still listed, drop them in the SQL Editor using `DROP FUNCTION IF EXISTS public.<old_function_name>(...);` only **after** confirming `FAMILY_SETUP.sql` succeeded.

---

## 3. GitHub

### A. Rename the repository
1. Open your repository on [GitHub](https://github.com/).
2. Click **Settings** (top tab bar) → **General**.
3. Under **Repository name**, change the name to **`Subern`** and click **Rename**.

### B. Update your local `git remote` URL
1. On your computer, open PowerShell in your project folder.
2. Check your current remote URL:
   ```powershell
   git remote -v
   ```
3. Update `origin` to the new `Subern` repository URL (replace `<your-username>` with your GitHub username):
   ```powershell
   git remote set-url origin https://github.com/<your-username>/Subern.git
   ```
4. Verify with `git remote -v` and `git fetch origin`.

### C. Check GitHub Actions secrets & branch protection (if used)
1. In your GitHub repo, go to **Settings** → **Secrets and variables** → **Actions**.
2. If you have CI/CD workflows that store the worker URL or app URL, update `VITE_STORAGE_API_URL` and `VITE_APP_BASE_URL`.
3. Check **Settings** → **Branches** to verify branch protection rules still apply cleanly after the rename.

---

## 4. Netlify or Cloudflare Pages (Web Hosting)

Follow the section matching the service that hosts your web app.

### Option A: Netlify
1. Sign in to [Netlify](https://app.netlify.com/) and open your site.
2. Go to **Site configuration** → **General** → **Site details** → click **Change site name**, set it to **`subern`** (or your preferred subdomain), and click **Save**.
3. Go to **Site configuration** → **Environment variables** → click **Add a variable** (or edit existing ones) and set:
   - `VITE_SUPABASE_URL` = your Supabase project URL
   - `VITE_SUPABASE_ANON_KEY` = your Supabase publishable/anon key
   - `VITE_STORAGE_API_URL` = `https://subern-storage.<your-subdomain>.workers.dev` (your deployed Cloudflare Worker URL)
   - `VITE_APP_BASE_URL` = `https://subern.app` (or your Netlify URL)
   - `VITE_RELEASE_BUILD` = `true`
4. If using a custom domain, go to **Domain management** → **Add a domain** and follow the DNS prompts.
5. Go to **Deploys** → **Trigger deploy** → **Clear cache and deploy site**.

### Option B: Cloudflare Pages
1. Open the [Cloudflare Dashboard](https://dash.cloudflare.com/) → **Workers & Pages** → select your Pages project (or create a new Pages project connected to your renamed `Subern` GitHub repo with build command `npm run build` and output directory `dist`).
2. Go to **Settings** → **Environment variables** (for Production & Preview) and add:
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY`
   - `VITE_STORAGE_API_URL` = `https://subern-storage.<your-subdomain>.workers.dev`
   - `VITE_APP_BASE_URL` = `https://subern.app` (or your `.pages.dev` URL)
   - `VITE_RELEASE_BUILD` = `true`
3. Under **Custom domains**, add `subern.app` (if applicable).
4. Trigger a new deployment under **Deployments** → **Retry deployment**.

---

## 5. Google Play Console (Android `com.subern.app`)

Because Android package IDs cannot be changed on an already-published Google Play listing, `com.subern.app` requires its own app listing in Google Play Console.

### A. Create a release signing keystore & `android/keystore.properties`
*(Skip if you already created a dedicated upload keystore for `com.subern.app`.)*
1. Open PowerShell in `android/` and generate an upload keystore (keep the `.jks` file and passwords backed up safely — never commit `.jks` or `keystore.properties` to Git):
   ```powershell
   keytool -genkey -v -keystore subern-release.jks -keyalg RSA -keysize 2048 -validity 10000 -alias subern-upload
   ```
2. Create `android/keystore.properties` (already in `.gitignore`) with:
   ```properties
   storeFile=subern-release.jks
   storePassword=YOUR_STORE_PASSWORD
   keyAlias=subern-upload
   keyPassword=YOUR_KEY_PASSWORD
   ```
3. Build the signed release App Bundle (`.aab`) and APK:
   ```powershell
   npm.cmd run android:sync
   cd android
   .\gradlew.bat bundleRelease assembleRelease
   ```
   - Signed bundle output: `android/app/build/outputs/bundle/release/app-release.aab`
   - Signed APK output: `android/app/build/outputs/apk/release/app-release.apk`

### B. Create the `Subern` app listing in Google Play Console
1. Sign in to [Google Play Console](https://play.google.com/console).
2. Click **Create app**:
   - **App name**: `Subern`
   - **Default language**: English (United States) or your choice
   - **App or game**: App
   - **Free or paid**: Free (or your choice)
3. Accept the Developer Program Policies and click **Create app**.
4. Under **Grow** → **Store presence** → **Main store listing**:
   - Upload your Subern app icon (`512×512`), feature graphic (`1024×500`), and phone screenshots.
   - Set **App name** to `Subern`, add a short description and full description.
5. Under **Policy and programs** → **App content**:
   - Set **Privacy policy** URL to `https://subern.app/privacy.html` (or your hosted `privacy.html` URL).
   - Complete **Data safety**, **App access**, **Ads**, and **Content rating** questionnaires.
6. Under **Testing** (Internal / Closed testing) or **Production** → **Create new release**:
   - Upload `android/app/build/outputs/bundle/release/app-release.aab`.
   - Enter release notes and click **Save** → **Review release**.

### C. Handling a previously uploaded legacy package listing (if applicable)
- If you previously uploaded an internal/closed test or production build under the old package ID:
  1. Open that old app in Google Play Console.
  2. Go to **Release** → **Setup** → **Advanced settings** → **App availability** and set it to **Unpublished** (so new users only install `Subern` / `com.subern.app`).
  3. Update any Play Store links in your website or docs to point to `https://play.google.com/store/apps/details?id=com.subern.app`.
