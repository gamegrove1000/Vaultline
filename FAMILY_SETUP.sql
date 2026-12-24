-- ============================================================================
-- VAULTLINE COMPLETE REAL BACKEND & FAMILY SETUP (Supabase SQL Editor / Migration)
-- Paste this entire file into Supabase Dashboard -> SQL Editor -> New Query -> Run
-- ============================================================================

create extension if not exists pgcrypto;

-- 0. Server-only secret store for hashing FAM- and LAP- codes (ZERO RLS policies = inaccessible to clients)
create table if not exists public.private_server_secrets (
  key text primary key,
  secret_value text not null,
  created_at timestamptz not null default now()
);
alter table public.private_server_secrets enable row level security;
revoke all on table public.private_server_secrets from anon, authenticated;

insert into public.private_server_secrets (key, secret_value)
values ('code_hmac_secret', encode(extensions.gen_random_bytes(32), 'hex'))
on conflict (key) do nothing;

-- 1. Core Account, Item Index, Devices & Transfer Commands
create table if not exists public.vault_accounts (
  user_id uuid primary key references auth.users(id) on delete cascade,
  wrapped_master_key text not null,
  key_check text not null,
  updated_at timestamptz not null default now()
);
alter table public.vault_accounts enable row level security;
drop policy if exists "Users manage own account key" on public.vault_accounts;
create policy "Users manage own account key" on public.vault_accounts
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

create table if not exists public.devices (
  id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  type text not null check (type in ('web', 'phone', 'host', 'laptop')),
  public_key text not null default '',
  sign_public_key text,
  revoked boolean not null default false,
  last_seen timestamptz not null default now(),
  created_at timestamptz not null default now()
);
alter table public.devices enable row level security;
drop policy if exists "Users manage own devices" on public.devices;
create policy "Users manage own devices" on public.devices
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

create table if not exists public.vault_items (
  id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  sha256 text not null,
  size_bytes bigint not null default 0,
  storage_status text not null default 'vault only',
  destination text not null default 'personal',
  family_laptop_id uuid,
  r2_key text,
  r2_thumb_key text,
  r2_proxy_key text,
  encrypted_metadata text not null,
  created_at timestamptz not null default now()
);
alter table public.vault_items enable row level security;
drop policy if exists "Users manage own vault items" on public.vault_items;
create policy "Users manage own vault items" on public.vault_items
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

create table if not exists public.transfer_commands (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  target_laptop_id uuid,
  action text not null default 'transfer_now',
  item_ids jsonb not null default '[]'::jsonb,
  status text not null default 'waiting',
  created_at timestamptz not null default now()
);
alter table public.transfer_commands enable row level security;
drop policy if exists "Users manage own transfer commands" on public.transfer_commands;
create policy "Users manage own transfer commands" on public.transfer_commands
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- 2. Family Groups (FAM- codes: phone-to-phone shared family album)
create table if not exists public.family_groups (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  owner_name text not null,
  name text not null,
  require_approval boolean not null default true,
  key_version integer not null default 1,
  created_at timestamptz not null default now()
);
alter table public.family_groups enable row level security;

create table if not exists public.family_group_members (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.family_groups(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'member' check (role in ('owner', 'member')),
  status text not null default 'pending' check (status in ('pending', 'active', 'declined', 'removed')),
  display_name text not null,
  public_key text,
  wrapped_group_key text,
  key_version integer not null default 1,
  auto_share_new boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (group_id, user_id)
);
alter table public.family_group_members enable row level security;

-- Code tables: clients can NEVER SELECT directly!
create table if not exists public.family_group_codes (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.family_groups(id) on delete cascade,
  code_hash text not null unique,
  expires_at timestamptz not null,
  max_uses integer not null default 10,
  use_count integer not null default 0,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
alter table public.family_group_codes enable row level security;
revoke all on table public.family_group_codes from anon, authenticated;

create table if not exists public.family_album_items (
  id text primary key,
  group_id uuid not null references public.family_groups(id) on delete cascade,
  added_by uuid not null references auth.users(id) on delete cascade,
  key_version integer not null default 1,
  r2_preview_key text not null,
  r2_original_key text,
  sha256 text not null,
  size_bytes bigint not null default 0,
  encrypted_metadata text not null,
  created_at timestamptz not null default now()
);
alter table public.family_album_items enable row level security;

-- 3. Family Laptops (LAP- codes: generated on the laptop itself, typed into phones)
create table if not exists public.family_laptops (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  owner_name text not null,
  device_id text not null references public.devices(id) on delete cascade,
  name text not null,
  default_quota_bytes bigint,
  free_disk_bytes bigint,
  has_backup_drive boolean not null default false,
  last_heartbeat timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (owner_id, device_id)
);
alter table public.family_laptops enable row level security;

create table if not exists public.family_laptop_codes (
  id uuid primary key default gen_random_uuid(),
  laptop_id uuid not null references public.family_laptops(id) on delete cascade,
  code_hash text not null unique,
  expires_at timestamptz not null,
  max_uses integer not null default 10,
  use_count integer not null default 0,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
alter table public.family_laptop_codes enable row level security;
revoke all on table public.family_laptop_codes from anon, authenticated;

create table if not exists public.family_laptop_members (
  id uuid primary key default gen_random_uuid(),
  laptop_id uuid not null references public.family_laptops(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'active', 'declined', 'removed')),
  quota_bytes bigint,
  used_bytes bigint not null default 0,
  last_backup_at timestamptz,
  removed_at timestamptz,
  display_name text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (laptop_id, user_id)
);
alter table public.family_laptop_members enable row level security;

-- 4. Join Attempts Audit & Rate Limiting (NEVER stores the code)
create table if not exists public.join_attempts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete cascade,
  ip_hash text,
  kind text not null check (kind in ('group', 'laptop')),
  success boolean not null,
  reason text not null,
  created_at timestamptz not null default now()
);
alter table public.join_attempts enable row level security;
drop policy if exists "Users read own join attempts" on public.join_attempts;
create policy "Users read own join attempts" on public.join_attempts
  for select using (auth.uid() = user_id);

-- 5. Admin & Private Crash Reports & App Config
create table if not exists public.admin_roles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  role text not null default 'admin',
  created_at timestamptz not null default now()
);
alter table public.admin_roles enable row level security;
drop policy if exists "users cannot read other admin rows" on public.admin_roles;
create policy "users cannot read other admin rows" on public.admin_roles
  for select using (auth.uid() = user_id);

create or replace function public.is_vaultline_admin()
returns boolean language sql security definer stable set search_path = public as $$
  select exists (select 1 from public.admin_roles where user_id = auth.uid() and role = 'admin');
$$;

create table if not exists public.crash_reports (
  id uuid primary key default gen_random_uuid(),
  app_version text not null,
  android_version text,
  phone_model text,
  screen_name text,
  error_text text not null,
  short_stack text,
  created_at timestamptz not null default now()
);
alter table public.crash_reports enable row level security;
drop policy if exists "users can insert scrubbed crash reports" on public.crash_reports;
create policy "users can insert scrubbed crash reports" on public.crash_reports
  for insert with check (auth.uid() is not null);
drop policy if exists "only admins can read crash reports" on public.crash_reports;
create policy "only admins can read crash reports" on public.crash_reports
  for select using (public.is_vaultline_admin());

create table if not exists public.app_config (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);
alter table public.app_config enable row level security;
drop policy if exists "anyone can read app config" on public.app_config;
create policy "anyone can read app config" on public.app_config for select using (true);
insert into public.app_config (key, value) values ('min_supported_version', '0.1.0') on conflict (key) do nothing;

-- ============================================================================
-- RLS POLICIES FOR FAMILY GROUPS, FAMILY LAPTOPS & ENCRYPTED BLOB ISOLATION
-- ============================================================================

create or replace function public.is_active_group_member(p_group_id uuid)
returns boolean language sql security definer stable set search_path = public as $$
  select exists (
    select 1 from public.family_group_members
    where group_id = p_group_id and user_id = auth.uid() and status = 'active'
  ) or exists (
    select 1 from public.family_groups
    where id = p_group_id and owner_id = auth.uid()
  );
$$;

drop policy if exists "Group visible to owner and members" on public.family_groups;
create policy "Group visible to owner and members" on public.family_groups
  for select using (
    owner_id = auth.uid() or exists (
      select 1 from public.family_group_members m
      where m.group_id = family_groups.id and m.user_id = auth.uid() and m.status in ('pending', 'active')
    )
  );
drop policy if exists "Owner updates own group" on public.family_groups;
create policy "Owner updates own group" on public.family_groups
  for update using (owner_id = auth.uid()) with check (owner_id = auth.uid());

drop policy if exists "Group members visible to owner and active peers" on public.family_group_members;
create policy "Group members visible to owner and active peers" on public.family_group_members
  for select using (
    user_id = auth.uid() or public.is_active_group_member(group_id)
  );
drop policy if exists "Member updates own auto_share_new" on public.family_group_members;
create policy "Member updates own auto_share_new" on public.family_group_members
  for update using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "Active group members read and add album items" on public.family_album_items;
create policy "Active group members read and add album items" on public.family_album_items
  for select using (public.is_active_group_member(group_id));
drop policy if exists "Active group members insert album items" on public.family_album_items;
create policy "Active group members insert album items" on public.family_album_items
  for insert with check (added_by = auth.uid() and public.is_active_group_member(group_id));

drop policy if exists "Family laptop visible to owner and members" on public.family_laptops;
create policy "Family laptop visible to owner and members" on public.family_laptops
  for select using (
    owner_id = auth.uid() or exists (
      select 1 from public.family_laptop_members lm
      where lm.laptop_id = family_laptops.id and lm.user_id = auth.uid() and lm.status in ('pending', 'active')
    )
  );
drop policy if exists "Owner updates family laptop" on public.family_laptops;
create policy "Owner updates family laptop" on public.family_laptops
  for update using (owner_id = auth.uid()) with check (owner_id = auth.uid());

drop policy if exists "Family laptop members visible to self and laptop owner" on public.family_laptop_members;
create policy "Family laptop members visible to self and laptop owner" on public.family_laptop_members
  for select using (
    user_id = auth.uid() or exists (
      select 1 from public.family_laptops fl where fl.id = family_laptop_members.laptop_id and fl.owner_id = auth.uid()
    )
  );

-- Family laptop owner device can read ONLY encrypted vault_items targeting their family laptop (never vault_accounts/keys)
drop policy if exists "Family laptop owner reads member encrypted blobs" on public.vault_items;
create policy "Family laptop owner reads member encrypted blobs" on public.vault_items
  for select using (
    family_laptop_id is not null and exists (
      select 1 from public.family_laptops fl
      join public.family_laptop_members flm on flm.laptop_id = fl.id
      where fl.id = vault_items.family_laptop_id
        and fl.owner_id = auth.uid()
        and flm.user_id = vault_items.user_id
        and flm.status = 'active'
    )
  );

-- ============================================================================
-- SECURITY DEFINER HELPERS & RPC FUNCTIONS (Fixed search_path)
-- ============================================================================

create or replace function public.normalize_vaultline_code(p_raw text)
returns text language sql immutable set search_path = public as $$
  select regexp_replace(upper(trim(coalesce(p_raw, ''))), '[^A-Z0-9]', '', 'g');
$$;

create or replace function public.hash_vaultline_code(p_normalized text)
returns text language plpgsql security definer set search_path = public, extensions as $$
declare
  v_secret text;
begin
  select secret_value into v_secret from public.private_server_secrets where key = 'code_hmac_secret';
  return encode(extensions.hmac(p_normalized, coalesce(v_secret, 'fallback-pepper'), 'sha256'), 'hex');
end;
$$;
revoke all on function public.hash_vaultline_code(text) from public, anon, authenticated;

create or replace function public.generate_unambiguous_code(p_prefix text)
returns text language plpgsql security definer set search_path = public, extensions as $$
declare
  v_alphabet constant text := '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  v_bytes bytea := extensions.gen_random_bytes(8);
  v_raw text := '';
  i int;
begin
  for i in 0..7 loop
    v_raw := v_raw || substr(v_alphabet, (get_byte(v_bytes, i) % 31) + 1, 1);
  end loop;
  return upper(p_prefix) || '-' || substr(v_raw, 1, 4) || '-' || substr(v_raw, 5, 4);
end;
$$;
revoke all on function public.generate_unambiguous_code(text) from public, anon, authenticated;

-- Create Family Group
create or replace function public.create_family_group(
  p_name text,
  p_owner_name text default 'Owner',
  p_require_approval boolean default true,
  p_owner_public_key text default null,
  p_owner_wrapped_group_key text default null
)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  v_uid uuid := auth.uid();
  v_group public.family_groups;
begin
  if v_uid is null then raise exception 'Not signed in'; end if;
  insert into public.family_groups (owner_id, owner_name, name, require_approval, key_version)
  values (v_uid, coalesce(nullif(trim(p_owner_name), ''), 'Owner'), coalesce(nullif(trim(p_name), ''), 'Our Family'), coalesce(p_require_approval, true), 1)
  returning * into v_group;

  insert into public.family_group_members (group_id, user_id, role, status, display_name, public_key, wrapped_group_key, key_version)
  values (v_group.id, v_uid, 'owner', 'active', v_group.owner_name, p_owner_public_key, p_owner_wrapped_group_key, 1);

  return jsonb_build_object('group_id', v_group.id, 'name', v_group.name, 'require_approval', v_group.require_approval, 'key_version', v_group.key_version);
end;
$$;

-- Create Group Code (FAM-XXXX-YYYY), revoking previous active codes for this group
create or replace function public.create_group_code(
  p_group_id uuid,
  p_ttl_seconds integer default 604800,
  p_max_uses integer default 10
)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  v_uid uuid := auth.uid();
  v_code text;
  v_norm text;
  v_hash text;
  v_exp timestamptz;
begin
  if v_uid is null then raise exception 'Not signed in'; end if;
  if not exists (select 1 from public.family_groups where id = p_group_id and owner_id = v_uid) then
    raise exception 'Only the family group owner can make a code.';
  end if;

  update public.family_group_codes set revoked_at = now()
  where group_id = p_group_id and revoked_at is null;

  v_code := public.generate_unambiguous_code('FAM');
  v_norm := public.normalize_vaultline_code(v_code);
  v_hash := public.hash_vaultline_code(v_norm);
  v_exp := now() + make_interval(secs => greatest(60, coalesce(p_ttl_seconds, 604800)));

  insert into public.family_group_codes (group_id, code_hash, expires_at, max_uses)
  values (p_group_id, v_hash, v_exp, greatest(1, coalesce(p_max_uses, 10)));

  return jsonb_build_object('code', v_code, 'expires_at', v_exp, 'max_uses', p_max_uses);
end;
$$;

-- Redeem Group Code (FAM-) with rate-limiting, wrong-type check, normalisation, and plain-English reasons
create or replace function public.redeem_group_code(
  p_code text,
  p_display_name text default 'Family member',
  p_public_key text default null
)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  v_uid uuid := auth.uid();
  v_norm text := public.normalize_vaultline_code(p_code);
  v_fails int;
  v_oldest timestamptz;
  v_wait_mins int;
  v_hash text;
  v_code_row public.family_group_codes;
  v_group public.family_groups;
  v_existing public.family_group_members;
  v_status text;
begin
  if v_uid is null then raise exception 'Not signed in'; end if;

  -- Check wrong-type prefix before anything else
  if left(v_norm, 3) = 'LAP' then
    insert into public.join_attempts (user_id, kind, success, reason) values (v_uid, 'group', false, 'wrong_code_type_laptop');
    return jsonb_build_object('ok', false, 'reason', 'wrong_code_type_laptop', 'message', 'That is a laptop code. Use Join a family laptop instead.');
  end if;

  -- Rate limit: 5 failed tries per account per 15 minutes
  select count(*), min(created_at) into v_fails, v_oldest
  from public.join_attempts
  where user_id = v_uid and success = false and created_at > now() - interval '15 minutes';

  if v_fails >= 5 then
    v_wait_mins := greatest(1, ceil(extract(epoch from ((v_oldest + interval '15 minutes') - now())) / 60.0)::int);
    return jsonb_build_object('ok', false, 'reason', 'rate_limited', 'message', format('Too many tries. Please wait %s minutes.', v_wait_mins));
  end if;

  v_hash := public.hash_vaultline_code(v_norm);
  select * into v_code_row from public.family_group_codes where code_hash = v_hash;

  if not found then
    insert into public.join_attempts (user_id, kind, success, reason) values (v_uid, 'group', false, 'invalid_code');
    return jsonb_build_object('ok', false, 'reason', 'invalid_code', 'message', 'That code did not work. Check it and try again.');
  end if;

  if v_code_row.revoked_at is not null then
    insert into public.join_attempts (user_id, kind, success, reason) values (v_uid, 'group', false, 'revoked');
    return jsonb_build_object('ok', false, 'reason', 'revoked', 'message', 'This code was turned off. Ask for a new one.');
  end if;

  if now() > v_code_row.expires_at then
    insert into public.join_attempts (user_id, kind, success, reason) values (v_uid, 'group', false, 'expired');
    return jsonb_build_object('ok', false, 'reason', 'expired', 'message', 'This code has expired. Ask for a new one.');
  end if;

  select * into v_group from public.family_groups where id = v_code_row.group_id;
  select * into v_existing from public.family_group_members where group_id = v_group.id and user_id = v_uid;

  if found and v_existing.status in ('active', 'pending') then
    return jsonb_build_object('ok', false, 'reason', 'already_joined', 'message',
      case when v_existing.status = 'active' then 'You already joined this group.'
      else format('Waiting for %s to allow you.', v_group.owner_name) end);
  end if;

  if v_code_row.use_count >= v_code_row.max_uses then
    insert into public.join_attempts (user_id, kind, success, reason) values (v_uid, 'group', false, 'max_uses');
    return jsonb_build_object('ok', false, 'reason', 'max_uses', 'message', 'This code is full. Ask for a new one.');
  end if;

  update public.family_group_codes set use_count = use_count + 1 where id = v_code_row.id;
  v_status := case when v_group.require_approval then 'pending' else 'active' end;

  insert into public.family_group_members (group_id, user_id, role, status, display_name, public_key, key_version, updated_at)
  values (v_group.id, v_uid, 'member', v_status, coalesce(nullif(trim(p_display_name), ''), 'Family member'), p_public_key, v_group.key_version, now())
  on conflict (group_id, user_id) do update
    set status = excluded.status, display_name = excluded.display_name, public_key = coalesce(excluded.public_key, family_group_members.public_key), updated_at = now();

  insert into public.join_attempts (user_id, kind, success, reason) values (v_uid, 'group', true, 'ok');

  return jsonb_build_object(
    'ok', true,
    'status', v_status,
    'group_id', v_group.id,
    'group_name', v_group.name,
    'owner_name', v_group.owner_name,
    'message', case when v_status = 'pending' then format('Waiting for %s to allow you.', v_group.owner_name) else 'You''re in' end
  );
end;
$$;

-- Approve / Decline / Remove Group Member & Leave Group (with key rotation)
create or replace function public.approve_group_member(
  p_group_id uuid,
  p_member_user_id uuid,
  p_wrapped_group_key text default null
)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.family_groups where id = p_group_id and owner_id = auth.uid()) then
    raise exception 'Only the owner can approve members.';
  end if;
  update public.family_group_members
  set status = 'active', wrapped_group_key = coalesce(p_wrapped_group_key, wrapped_group_key), updated_at = now()
  where group_id = p_group_id and user_id = p_member_user_id;
  return jsonb_build_object('ok', true, 'status', 'active');
end;
$$;

create or replace function public.decline_group_member(p_group_id uuid, p_member_user_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.family_groups where id = p_group_id and owner_id = auth.uid()) then
    raise exception 'Only the owner can decline members.';
  end if;
  update public.family_group_members set status = 'declined', updated_at = now()
  where group_id = p_group_id and user_id = p_member_user_id;
  return jsonb_build_object('ok', true, 'status', 'declined');
end;
$$;

create or replace function public.remove_group_member(p_group_id uuid, p_member_user_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_new_ver int;
begin
  if not exists (select 1 from public.family_groups where id = p_group_id and owner_id = auth.uid()) then
    raise exception 'Only the owner can remove members.';
  end if;
  update public.family_group_members set status = 'removed', wrapped_group_key = null, updated_at = now()
  where group_id = p_group_id and user_id = p_member_user_id;

  update public.family_groups set key_version = key_version + 1 where id = p_group_id returning key_version into v_new_ver;
  return jsonb_build_object('ok', true, 'status', 'removed', 'new_key_version', v_new_ver);
end;
$$;

create or replace function public.leave_group(p_group_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_new_ver int;
begin
  update public.family_group_members set status = 'removed', wrapped_group_key = null, updated_at = now()
  where group_id = p_group_id and user_id = auth.uid();

  update public.family_groups set key_version = key_version + 1 where id = p_group_id returning key_version into v_new_ver;
  return jsonb_build_object('ok', true, 'status', 'left', 'new_key_version', v_new_ver);
end;
$$;

-- Register Family Laptop & Create Laptop Code (LAP-XXXX-YYYY — ONLY from a signed-in laptop device!)
create or replace function public.register_family_laptop(
  p_device_id text,
  p_name text default 'Family laptop',
  p_owner_name text default 'Owner',
  p_default_quota_bytes bigint default 53687091200
)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_dev public.devices;
  v_lap public.family_laptops;
begin
  if v_uid is null then raise exception 'Not signed in'; end if;
  select * into v_dev from public.devices where id = p_device_id and user_id = v_uid and not revoked;
  if not found or v_dev.type not in ('host', 'laptop') then
    raise exception 'Laptop codes can only be created from a signed-in laptop device.';
  end if;

  insert into public.family_laptops (owner_id, owner_name, device_id, name, default_quota_bytes, last_heartbeat)
  values (v_uid, coalesce(nullif(trim(p_owner_name), ''), 'Owner'), p_device_id, coalesce(nullif(trim(p_name), ''), 'Family laptop'), p_default_quota_bytes, now())
  on conflict (owner_id, device_id) do update
    set name = excluded.name, default_quota_bytes = excluded.default_quota_bytes, last_heartbeat = now()
  returning * into v_lap;

  return jsonb_build_object('laptop_id', v_lap.id, 'name', v_lap.name, 'default_quota_bytes', v_lap.default_quota_bytes);
end;
$$;

create or replace function public.create_laptop_code(
  p_laptop_id uuid,
  p_device_id text,
  p_ttl_seconds integer default 86400,
  p_max_uses integer default 10
)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  v_uid uuid := auth.uid();
  v_lap public.family_laptops;
  v_code text;
  v_norm text;
  v_hash text;
  v_exp timestamptz;
begin
  if v_uid is null then raise exception 'Not signed in'; end if;
  select * into v_lap from public.family_laptops where id = p_laptop_id and owner_id = v_uid and device_id = p_device_id;
  if not found then
    raise exception 'Laptop codes can only be made from that signed-in laptop itself.';
  end if;

  update public.family_laptop_codes set revoked_at = now()
  where laptop_id = p_laptop_id and revoked_at is null;

  v_code := public.generate_unambiguous_code('LAP');
  v_norm := public.normalize_vaultline_code(v_code);
  v_hash := public.hash_vaultline_code(v_norm);
  v_exp := now() + make_interval(secs => greatest(60, coalesce(p_ttl_seconds, 86400)));

  insert into public.family_laptop_codes (laptop_id, code_hash, expires_at, max_uses)
  values (p_laptop_id, v_hash, v_exp, greatest(1, coalesce(p_max_uses, 10)));

  return jsonb_build_object('code', v_code, 'expires_at', v_exp, 'max_uses', p_max_uses);
end;
$$;

create or replace function public.redeem_laptop_code(
  p_code text,
  p_display_name text default 'Family phone'
)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  v_uid uuid := auth.uid();
  v_norm text := public.normalize_vaultline_code(p_code);
  v_fails int;
  v_oldest timestamptz;
  v_wait_mins int;
  v_hash text;
  v_code_row public.family_laptop_codes;
  v_lap public.family_laptops;
  v_existing public.family_laptop_members;
begin
  if v_uid is null then raise exception 'Not signed in'; end if;

  if left(v_norm, 3) = 'FAM' then
    insert into public.join_attempts (user_id, kind, success, reason) values (v_uid, 'laptop', false, 'wrong_code_type_group');
    return jsonb_build_object('ok', false, 'reason', 'wrong_code_type_group', 'message', 'That is a group code. Use Join a family group instead.');
  end if;

  select count(*), min(created_at) into v_fails, v_oldest
  from public.join_attempts
  where user_id = v_uid and success = false and created_at > now() - interval '15 minutes';

  if v_fails >= 5 then
    v_wait_mins := greatest(1, ceil(extract(epoch from ((v_oldest + interval '15 minutes') - now())) / 60.0)::int);
    return jsonb_build_object('ok', false, 'reason', 'rate_limited', 'message', format('Too many tries. Please wait %s minutes.', v_wait_mins));
  end if;

  v_hash := public.hash_vaultline_code(v_norm);
  select * into v_code_row from public.family_laptop_codes where code_hash = v_hash;

  if not found then
    insert into public.join_attempts (user_id, kind, success, reason) values (v_uid, 'laptop', false, 'invalid_code');
    return jsonb_build_object('ok', false, 'reason', 'invalid_code', 'message', 'That code did not work. Check it and try again.');
  end if;

  if v_code_row.revoked_at is not null then
    insert into public.join_attempts (user_id, kind, success, reason) values (v_uid, 'laptop', false, 'revoked');
    return jsonb_build_object('ok', false, 'reason', 'revoked', 'message', 'This code was turned off. Ask for a new one.');
  end if;

  if now() > v_code_row.expires_at then
    insert into public.join_attempts (user_id, kind, success, reason) values (v_uid, 'laptop', false, 'expired');
    return jsonb_build_object('ok', false, 'reason', 'expired', 'message', 'This code has expired. Ask for a new one.');
  end if;

  select * into v_lap from public.family_laptops where id = v_code_row.laptop_id;
  select * into v_existing from public.family_laptop_members where laptop_id = v_lap.id and user_id = v_uid;

  if found and v_existing.status in ('active', 'pending') then
    return jsonb_build_object('ok', false, 'reason', 'already_joined', 'message',
      case when v_existing.status = 'active' then 'You already joined this group.'
      else format('Waiting for %s to allow you.', v_lap.owner_name) end);
  end if;

  if v_code_row.use_count >= v_code_row.max_uses then
    insert into public.join_attempts (user_id, kind, success, reason) values (v_uid, 'laptop', false, 'max_uses');
    return jsonb_build_object('ok', false, 'reason', 'max_uses', 'message', 'This code is full. Ask for a new one.');
  end if;

  update public.family_laptop_codes set use_count = use_count + 1 where id = v_code_row.id;

  insert into public.family_laptop_members (laptop_id, user_id, status, quota_bytes, display_name, updated_at)
  values (v_lap.id, v_uid, 'pending', v_lap.default_quota_bytes, coalesce(nullif(trim(p_display_name), ''), 'Family phone'), now())
  on conflict (laptop_id, user_id) do update
    set status = 'pending', display_name = excluded.display_name, updated_at = now();

  insert into public.join_attempts (user_id, kind, success, reason) values (v_uid, 'laptop', true, 'ok');

  return jsonb_build_object(
    'ok', true,
    'status', 'pending',
    'laptop_id', v_lap.id,
    'laptop_name', v_lap.name,
    'owner_name', v_lap.owner_name,
    'message', format('Waiting for %s to allow you.', v_lap.owner_name)
  );
end;
$$;

create or replace function public.approve_laptop_member(p_laptop_id uuid, p_member_user_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.family_laptops where id = p_laptop_id and owner_id = auth.uid()) then
    raise exception 'Only the family laptop owner can allow phones.';
  end if;
  update public.family_laptop_members set status = 'active', updated_at = now()
  where laptop_id = p_laptop_id and user_id = p_member_user_id;
  return jsonb_build_object('ok', true, 'status', 'active');
end;
$$;

create or replace function public.decline_laptop_member(p_laptop_id uuid, p_member_user_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.family_laptops where id = p_laptop_id and owner_id = auth.uid()) then
    raise exception 'Only the family laptop owner can decline phones.';
  end if;
  update public.family_laptop_members set status = 'declined', updated_at = now()
  where laptop_id = p_laptop_id and user_id = p_member_user_id;
  return jsonb_build_object('ok', true, 'status', 'declined');
end;
$$;

create or replace function public.remove_laptop_member(p_laptop_id uuid, p_member_user_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.family_laptops where id = p_laptop_id and owner_id = auth.uid()) then
    raise exception 'Only the family laptop owner can remove phones.';
  end if;
  update public.family_laptop_members
  set status = 'removed', removed_at = now(), updated_at = now()
  where laptop_id = p_laptop_id and user_id = p_member_user_id;
  return jsonb_build_object('ok', true, 'status', 'removed', 'keep_days', 30);
end;
$$;

create or replace function public.leave_family_laptop(p_laptop_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  update public.family_laptop_members
  set status = 'removed', removed_at = now(), updated_at = now()
  where laptop_id = p_laptop_id and user_id = auth.uid();
  return jsonb_build_object('ok', true, 'status', 'removed', 'keep_days', 30);
end;
$$;

-- Enable Supabase Realtime on member/command tables
do $$
begin
  begin alter publication supabase_realtime add table public.family_group_members; exception when others then null; end;
  begin alter publication supabase_realtime add table public.family_laptop_members; exception when others then null; end;
  begin alter publication supabase_realtime add table public.transfer_commands; exception when others then null; end;
  begin alter publication supabase_realtime add table public.devices; exception when others then null; end;
end $$;


-- ============================================================================
-- AUTH HARDENING: ATOMIC PASSWORD CHANGE, 24H KEY BACKUP & OPT-IN EASY RECOVERY
-- ============================================================================
alter table public.vault_accounts
  add column if not exists key_version integer not null default 1,
  add column if not exists previous_wrapped_master_key text,
  add column if not exists previous_wrapped_expires_at timestamptz,
  add column if not exists recovery_mode text not null default 'private' check (recovery_mode in ('private', 'easy'));

create table if not exists public.easy_recovery_keys (
  user_id uuid primary key references auth.users(id) on delete cascade,
  server_wrapped_key text not null,
  enabled boolean not null default false,
  consented_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.easy_recovery_keys enable row level security;
revoke all on table public.easy_recovery_keys from anon, authenticated;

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
