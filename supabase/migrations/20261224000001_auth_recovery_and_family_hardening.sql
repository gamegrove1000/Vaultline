-- ============================================================================
-- SUBERN AUTH HARDENING, ATOMIC PASSWORD CHANGE & EASY RECOVERY MIGRATION
-- Adds key_version, 24-hour previous wrapped key backup, recovery_mode,
-- opt-in easy_recovery_keys (server-only RLS), and easy_recovery_audit_log.
-- ============================================================================

alter table public.vault_accounts
  add column if not exists key_version integer not null default 1,
  add column if not exists previous_wrapped_master_key text,
  add column if not exists previous_wrapped_expires_at timestamptz,
  add column if not exists recovery_mode text not null default 'private' check (recovery_mode in ('private', 'easy'));

-- Opt-in Easy Recovery server-wrapped master keys: ZERO client access!
-- Only the Supabase Edge Function (service_role) reads/writes this table.
create table if not exists public.easy_recovery_keys (
  user_id uuid primary key references auth.users(id) on delete cascade,
  server_wrapped_key text not null,
  enabled boolean not null default false,
  consented_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.easy_recovery_keys enable row level security;
revoke all on table public.easy_recovery_keys from anon, authenticated;

-- Audit log for every Easy Recovery enable/disable/recover event
create table if not exists public.easy_recovery_audit_log (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  event text not null check (event in ('enabled', 'disabled', 'recovered', 'recover_denied')),
  detail text not null default '',
  created_at timestamptz not null default now()
);
alter table public.easy_recovery_audit_log enable row level security;
drop policy if exists "Users read own easy recovery audit log" on public.easy_recovery_audit_log;
create policy "Users read own easy recovery audit log" on public.easy_recovery_audit_log
  for select using (auth.uid() = user_id);
