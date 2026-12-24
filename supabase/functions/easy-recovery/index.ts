// Supabase Edge Function: easy-recovery
// Opt-in ONLY (OFF by default). Wraps a user's master key with a server-held secret
// (EASY_RECOVERY_SECRET) ONLY when the user explicitly consents, allows unwrapping ONLY
// after a verified email password reset, and logs every enable/unwrap/disable event.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
  });
}

async function importServerWrapKey(secretStr: string): Promise<CryptoKey> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secretStr));
  return crypto.subtle.importKey('raw', hash, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

async function wrapWithServerSecret(plainB64: string, secretStr: string): Promise<string> {
  const key = await importServerWrapKey(secretStr);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    new TextEncoder().encode(plainB64)
  );
  return JSON.stringify({
    v: 1,
    iv: btoa(String.fromCharCode(...iv)),
    ct: btoa(String.fromCharCode(...new Uint8Array(cipher))),
  });
}

async function unwrapWithServerSecret(wrappedJson: string, secretStr: string): Promise<string> {
  const parsed = JSON.parse(wrappedJson);
  const iv = Uint8Array.from(atob(parsed.iv), (c) => c.charCodeAt(0));
  const ct = Uint8Array.from(atob(parsed.ct), (c) => c.charCodeAt(0));
  const key = await importServerWrapKey(secretStr);
  const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
  return new TextDecoder().decode(plainBuf);
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });

  const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  const serverSecret = Deno.env.get('EASY_RECOVERY_SECRET') || '';
  if (!supabaseUrl || !serviceRoleKey || !serverSecret) {
    return json({ ok: false, message: 'Easy Recovery server secret is not configured.' }, 500);
  }

  const authHeader = req.headers.get('Authorization') || '';
  const jwt = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!jwt) return json({ ok: false, message: 'Sign in required.' }, 401);

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: userData, error: userErr } = await admin.auth.getUser(jwt);
  if (userErr || !userData?.user?.id) {
    return json({ ok: false, message: 'Invalid session.' }, 401);
  }
  const userId = userData.user.id;
  const body = await req.json().catch(() => ({}));
  const action = String(body.action || '');

  if (action === 'enable') {
    if (!body.consent_acknowledged || !body.master_key_b64) {
      return json({ ok: false, message: 'Explicit consent and master key are required.' }, 400);
    }
    const serverWrapped = await wrapWithServerSecret(String(body.master_key_b64), serverSecret);
    await admin.from('easy_recovery_keys').upsert({
      user_id: userId,
      server_wrapped_key: serverWrapped,
      enabled: true,
      consented_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    await admin
      .from('vault_accounts')
      .update({ recovery_mode: 'easy', updated_at: new Date().toISOString() })
      .eq('user_id', userId);
    await admin.from('easy_recovery_audit_log').insert({
      user_id: userId,
      event: 'enabled',
      detail: 'User explicitly enabled Easy Recovery',
    });
    return json({ ok: true, enabled: true });
  }

  if (action === 'disable') {
    await admin.from('easy_recovery_keys').delete().eq('user_id', userId);
    await admin
      .from('vault_accounts')
      .update({ recovery_mode: 'private', updated_at: new Date().toISOString() })
      .eq('user_id', userId);
    await admin.from('easy_recovery_audit_log').insert({
      user_id: userId,
      event: 'disabled',
      detail: 'User disabled Easy Recovery and removed server copy',
    });
    return json({ ok: true, enabled: false });
  }

  if (action === 'recover_after_email_reset') {
    // Verify that user actually has Easy Recovery enabled
    const { data: row, error: rowErr } = await admin
      .from('easy_recovery_keys')
      .select('server_wrapped_key, enabled')
      .eq('user_id', userId)
      .maybeSingle();

    if (rowErr || !row || !row.enabled || !row.server_wrapped_key) {
      return json({ ok: false, message: 'Easy Recovery is not enabled for this account.' }, 403);
    }

    // Require a recent verified recovery/email reset (recovery_sent_at within last 24h)
    const recoverySentAt = userData.user.recovery_sent_at
      ? new Date(userData.user.recovery_sent_at).getTime()
      : 0;
    const within24h = recoverySentAt > 0 && Date.now() - recoverySentAt <= 24 * 60 * 60 * 1000;
    if (!within24h) {
      await admin.from('easy_recovery_audit_log').insert({
        user_id: userId,
        event: 'recover_denied',
        detail: 'No verified email reset within the last 24 hours',
      });
      return json(
        { ok: false, message: 'Easy Recovery can only be used after a verified email password reset.' },
        403
      );
    }

    const masterKeyB64 = await unwrapWithServerSecret(row.server_wrapped_key, serverSecret);
    await admin.from('easy_recovery_audit_log').insert({
      user_id: userId,
      event: 'recovered',
      detail: 'Master key unwrapped after verified email reset',
    });
    return json({ ok: true, master_key_b64: masterKeyB64 });
  }

  return json({ ok: false, message: 'Unknown action.' }, 400);
});
