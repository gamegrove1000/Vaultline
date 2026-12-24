-- Subern Supabase Schema with strict Row-Level Security (RLS)
-- Every table locks rows to auth.uid() = user_id so database anon access cannot read other users' data.

create table if not exists vault_accounts (
  user_id uuid primary key references auth.users(id) on delete cascade,
  wrapped_master_key text not null,
  key_check text not null,
  updated_at timestamptz not null default now()
);

alter table vault_accounts enable row level security;
drop policy if exists "Users manage own account key" on vault_accounts;
create policy "Users manage own account key"
  on vault_accounts for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create table if not exists vault_items (
  id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  sha256 text not null,
  storage_status text not null default 'vault only',
  r2_key text,
  r2_thumb_key text,
  r2_proxy_key text,
  encrypted_metadata text not null,
  created_at timestamptz not null default now()
);

alter table vault_items enable row level security;
drop policy if exists "Users manage own vault items" on vault_items;
create policy "Users manage own vault items"
  on vault_items for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create table if not exists devices (
  id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  type text not null check (type in ('web', 'phone', 'host')),
  public_key text not null,
  sign_public_key text,
  revoked boolean not null default false,
  last_seen timestamptz not null default now()
);

alter table devices enable row level security;
drop policy if exists "Users manage own devices" on devices;
create policy "Users manage own devices"
  on devices for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create table if not exists fetch_requests (
  id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  item_id text not null references vault_items(id) on delete cascade,
  host_device_id text not null references devices(id) on delete cascade,
  status text not null default 'pending',
  temp_r2_key text,
  expires_at timestamptz,
  created_at timestamptz not null default now()
);

alter table fetch_requests enable row level security;
drop policy if exists "Users manage own fetch requests" on fetch_requests;
create policy "Users manage own fetch requests"
  on fetch_requests for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Family Storage (Hub) Tables with strict Row-Level Security
create table if not exists hubs (
  id text primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  owner_name text not null,
  name text not null,
  default_quota_bytes bigint,
  has_backup_drive boolean not null default false,
  last_heartbeat timestamptz,
  created_at timestamptz not null default now()
);

alter table hubs enable row level security;
drop policy if exists "Owners manage own hubs" on hubs;
create policy "Owners manage own hubs"
  on hubs for all
  using (auth.uid() = owner_id)
  with check (auth.uid() = owner_id);

create table if not exists hub_members (
  id text primary key,
  hub_id text not null references hubs(id) on delete cascade,
  member_id uuid not null references auth.users(id) on delete cascade,
  member_name text not null,
  status text not null check (status in ('pending', 'active', 'paused', 'removed')),
  quota_bytes bigint,
  used_bytes bigint not null default 0,
  last_backup_at timestamptz,
  removed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (hub_id, member_id)
);

alter table hub_members enable row level security;
drop policy if exists "Members read own membership" on hub_members;
create policy "Members read own membership"
  on hub_members for select
  using (auth.uid() = member_id);
drop policy if exists "Members can request join or leave" on hub_members;
create policy "Members can request join or leave"
  on hub_members for insert
  with check (auth.uid() = member_id and status = 'pending');
drop policy if exists "Hub owners manage their hub members" on hub_members;
create policy "Hub owners manage their hub members"
  on hub_members for all
  using (exists (select 1 from hubs h where h.id = hub_members.hub_id and h.owner_id = auth.uid()))
  with check (exists (select 1 from hubs h where h.id = hub_members.hub_id and h.owner_id = auth.uid()));

create table if not exists hub_invites (
  id text primary key,
  hub_id text not null references hubs(id) on delete cascade,
  label text not null,
  hashed_code text not null,
  expires_at timestamptz not null,
  used_at timestamptz,
  attempts integer not null default 0,
  revoked boolean not null default false,
  created_at timestamptz not null default now()
);

alter table hub_invites enable row level security;
drop policy if exists "Hub owners manage own invites" on hub_invites;
create policy "Hub owners manage own invites"
  on hub_invites for all
  using (exists (select 1 from hubs h where h.id = hub_invites.hub_id and h.owner_id = auth.uid()))
  with check (exists (select 1 from hubs h where h.id = hub_invites.hub_id and h.owner_id = auth.uid()));

-- Hub owner's device can read ONLY encrypted vault_items of active members (never vault_accounts/keys)
drop policy if exists "Hub owners read active member encrypted blobs only" on vault_items;
create policy "Hub owners read active member encrypted blobs only"
  on vault_items for select
  using (
    exists (
      select 1
      from hub_members hm
      join hubs h on h.id = hm.hub_id
      where hm.member_id = vault_items.user_id
        and hm.status = 'active'
        and h.owner_id = auth.uid()
    )
  );


-- ============================================================================
-- ADMIN ROLE & PROTECTED USAGE TOTALS (Launch Readiness Part 3)
-- Only accounts explicitly listed in admin_roles may read aggregate totals.
-- ============================================================================
create table if not exists public.admin_roles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  role text not null default 'admin',
  created_at timestamptz not null default now()
);

alter table public.admin_roles enable row level security;

drop policy if exists "users cannot read other admin rows" on public.admin_roles;
create policy "users cannot read other admin rows" on public.admin_roles
  for select using (auth.uid() = user_id);

create or replace function public.is_subern_admin()
returns boolean
language sql
security definer
stable
as $$
  select exists (
    select 1 from public.admin_roles
    where user_id = auth.uid() and role = 'admin'
  );
$$;

create or replace function public.get_admin_usage_totals()
returns table (
  total_users bigint,
  total_items bigint,
  total_bytes bigint
)
language plpgsql
security definer
as $$
begin
  if not public.is_subern_admin() then
    raise exception 'Forbidden: admin role required';
  end if;

  return query
  select
    count(distinct owner_id)::bigint as total_users,
    count(*)::bigint as total_items,
    coalesce(sum(size_bytes), 0)::bigint as total_bytes
  from public.vault_items;
end;
$$;


-- ============================================================================
-- PRIVATE CRASH REPORTS (Part 6: Insert-only for users, Admin-only SELECT)
-- ============================================================================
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
  for select using (public.is_subern_admin());

-- ============================================================================
-- APP CONFIG / MINIMUM SUPPORTED VERSION (Part 7)
-- ============================================================================
create table if not exists public.app_config (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);

alter table public.app_config enable row level security;

drop policy if exists "anyone can read app config" on public.app_config;
create policy "anyone can read app config" on public.app_config
  for select using (true);

drop policy if exists "only admins can modify app config" on public.app_config;
create policy "only admins can modify app config" on public.app_config
  for all using (public.is_subern_admin());

insert into public.app_config (key, value)
values ('min_supported_version', '0.1.0')
on conflict (key) do nothing;
