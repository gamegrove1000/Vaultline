# Subern Custom SMTP & Email Reset Setup Guide

Follow these click-by-click steps in the Supabase Dashboard to send password reset and signup confirmation emails from your own verified domain (instead of Supabase's built-in 2-emails/hour sender).

---

## Step 1: Connect Your Custom SMTP Provider (5 minutes)

1. Verify your domain (SPF, DKIM, DMARC) with your SMTP provider (e.g., Resend, Postmark, AWS SES, or Brevo) and create an SMTP username/password or API key.
2. Open your **Supabase Dashboard** → **Project Settings** → **Authentication** → **SMTP Settings**.
3. Toggle **Enable Custom SMTP** to **ON**.
4. Fill in:
   - **Sender email:** `noreply@yourdomain.com` (must match your verified domain)
   - **Sender name:** `Subern`
   - **Host:** your SMTP host (e.g. `smtp.resend.com` or `email-smtp.us-east-1.amazonaws.com`)
   - **Port:** `465` (TLS) or `587` (STARTTLS)
   - **Username / Password:** your SMTP credentials
   - **Minimum interval per user:** `60` seconds (matches the app's 60-second cooldown)
5. Click **Save**.

---

## Step 2: Configure Rate Limits (2 minutes)

1. Go to **Authentication** → **Rate Limits**.
2. Set **Emails sent** rate limit to match your expected launch volume (e.g., `30` per hour for family beta, higher for production).
3. Keep **Token refreshes** and **Sign-ins** at safe anti-brute-force defaults (e.g. `30` per 5 minutes).
4. Click **Save**.

---

## Step 3: Set Site URL and Redirect URLs (2 minutes)

1. Go to **Authentication** → **URL Configuration**.
2. Set **Site URL** to your deployed web app URL (`APP_BASE_URL`), for example:
   - `https://subern.app`
3. Under **Redirect URLs**, click **Add URL** and add:
   - `https://subern.app/reset-password`
   - `https://subern.app/index.html`
   - For local testing, also add `http://localhost:5173/reset-password`
4. Set `VITE_APP_BASE_URL=https://subern.app` in your build `.env` file (one single setting used by "Forgot password?").
5. Click **Save**.

---

## Step 4: Paste the Branded Subern Email Templates (3 minutes)

1. Go to **Authentication** → **Email Templates**.
2. Click **Reset Password**:
   - **Subject:** `Reset your Subern password`
   - **Body:** Copy and paste the entire contents of `supabase/email-templates/reset-password.html`.
   - Click **Save**.
3. Click **Confirm Signup**:
   - **Subject:** `Confirm your Subern email`
   - **Body:** Copy and paste the entire contents of `supabase/email-templates/confirm-signup.html`.
   - Click **Save**.

---

## Step 5: Test End-to-End (2 minutes)

1. Open Subern on your phone or browser, tap **Account** → **Forgot password?**
2. Enter your test email and tap **Send reset link by email**.
3. Confirm the app says: `"If this email has an account, we sent a link."` and starts the 60-second cooldown.
4. Check your inbox: verify the email arrives from `Subern <noreply@yourdomain.com>` in cream & deep red with a big button and plain fallback link.
5. Click the button → verify `/reset-password` opens, enter your new password twice, and confirm you see: `"Password changed. Open the app and sign in."`
6. Click the same link a second time → verify it shows the expired/used message with the **Send a new link** button.
7. Open the Subern app and sign in with the new password:
   - On a **trusted phone** (fingerprint enabled): Subern unlocks the Keystore master key and re-wraps it with your new password automatically.
   - On a **new/untrusted device** (Private mode): Subern shows `"Your login is reset. To open your photos, enter your Keys."`
