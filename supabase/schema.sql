-- Vaultline Supabase Schema with strict Row-Level Security (RLS)
-- Every table locks rows to auth.uid() = user_id so database anon access cannot read other users' data.

create table if not exists vault_accounts (
  user_id uuid primary key references auth.users(id) on delete cascade,
  wrapped_master_key text not null,
  key_check text not null,
  updated_at timestamptz not null default now()
);

alter table vault_accounts enable row level security;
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
create policy "Users manage own fetch requests"
  on fetch_requests for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);
