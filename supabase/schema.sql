-- DealRadar CZ – Supabase (PostgreSQL) schéma pro automatické zálohy každých 10 minut
-- Spusť tento skript jednorázově v Supabase Dashboard -> SQL Editor -> New Query

create table if not exists public.dealradar_watchlists (
  id text primary key,
  name text not null,
  mode text not null,
  enabled boolean not null default true,
  config jsonb not null,
  updated_at timestamptz not null default now()
);

create table if not exists public.dealradar_deals (
  id text primary key,
  external_id text,
  source text not null,
  watchlist_id text,
  watchlist_name text,
  mode text not null,
  title text not null,
  price_czk integer,
  quick_sale_price_czk integer,
  score integer,
  location text,
  postal_code text,
  distance_km integer,
  url text,
  evaluation jsonb not null default '{}'::jsonb,
  raw jsonb not null default '{}'::jsonb,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  notified_at timestamptz,
  is_active boolean not null default true
);

create index if not exists dealradar_deals_mode_score_idx
  on public.dealradar_deals (mode, score desc, last_seen_at desc);

create table if not exists public.dealradar_scan_runs (
  id bigint generated always as identity primary key,
  ran_at timestamptz not null default now(),
  duration_ms integer,
  trigger text,
  raw_fetched integer default 0,
  filtered_out integer default 0,
  filtered_not_cheap integer default 0,
  new_deals integer default 0,
  total_stored integer default 0,
  notified integer default 0,
  market_comps_pool_size integer default 0,
  market_total_reported integer default 0,
  status jsonb not null default '{}'::jsonb
);

create index if not exists dealradar_scan_runs_ran_at_idx
  on public.dealradar_scan_runs (ran_at desc);

create table if not exists public.dealradar_market_comps (
  id text primary key,
  updated_at timestamptz not null default now(),
  pool_count integer default 0,
  total_market_reported integer default 0,
  summary jsonb not null default '{}'::jsonb
);

-- RLS: GitHub Actions zapisuje pomocí SUPABASE_SERVICE_ROLE_KEY (obchází RLS);
-- PWA může volitelně číst veřejné výsledky přes anon key.
alter table public.dealradar_watchlists enable row level security;
alter table public.dealradar_deals enable row level security;
alter table public.dealradar_scan_runs enable row level security;
alter table public.dealradar_market_comps enable row level security;

drop policy if exists "Public read dealradar_watchlists" on public.dealradar_watchlists;
create policy "Public read dealradar_watchlists" on public.dealradar_watchlists
  for select using (true);

drop policy if exists "Public read dealradar_deals" on public.dealradar_deals;
create policy "Public read dealradar_deals" on public.dealradar_deals
  for select using (true);

drop policy if exists "Public read dealradar_scan_runs" on public.dealradar_scan_runs;
create policy "Public read dealradar_scan_runs" on public.dealradar_scan_runs
  for select using (true);

drop policy if exists "Public read dealradar_market_comps" on public.dealradar_market_comps;
create policy "Public read dealradar_market_comps" on public.dealradar_market_comps
  for select using (true);

grant usage on schema public to anon, authenticated, service_role;
grant select on public.dealradar_watchlists, public.dealradar_deals, public.dealradar_scan_runs, public.dealradar_market_comps to anon, authenticated;
grant all on public.dealradar_watchlists, public.dealradar_deals, public.dealradar_scan_runs, public.dealradar_market_comps to service_role;
grant usage, select on all sequences in schema public to service_role;
