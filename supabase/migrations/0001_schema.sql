-- OpenBursar schema. Tables live in `fin` (not exposed by Supabase's Data API).
-- Providers (Plaid, Demo, later SimpleFIN/CSV/...) never write here directly; lib/sync.ts does.
create schema if not exists fin;
create schema if not exists agent;

-- Key/value settings. Secrets (provider keys) are stored encrypted in secret_enc.
create table fin.settings (
  key text primary key,
  value jsonb,
  secret_enc text,
  updated_at timestamptz not null default now()
);

-- Owners allowed to use this deployment. Admitted on first confirmed-email login (OWNER_EMAILS).
create table fin.members (
  user_id uuid primary key,
  email text not null unique,
  created_at timestamptz not null default now()
);

-- One row per linked login at a provider (a Plaid Item, a SimpleFIN token, a CSV source, ...).
create table fin.connections (
  id uuid primary key default gen_random_uuid(),
  provider text not null,                       -- plaid | demo | simplefin | csv | manual
  external_id text not null,                    -- provider's id for this connection
  institution_name text,
  secret_enc text,                              -- provider credential (encrypted); null for demo/manual
  cursor jsonb,                                 -- opaque to core; owned by the provider
  status text not null default 'ok',            -- ok | needs_reauth | error | disconnected
  error text,
  expires_at timestamptz,                       -- consent expiry (EU providers)
  sync_lease uuid,
  sync_lease_until timestamptz,
  sync_requested_at timestamptz,
  last_synced_at timestamptz,
  created_at timestamptz not null default now(),
  unique (provider, external_id)
);

create table fin.accounts (
  id uuid primary key default gen_random_uuid(),
  connection_id uuid not null references fin.connections(id) on delete cascade,
  external_id text not null,
  name text, official_name text, mask text,
  type text,                                    -- depository | credit | loan | investment | other
  subtype text,
  currency text,
  current_balance numeric, available_balance numeric, credit_limit numeric,
  balance_updated_at timestamptz,
  hidden boolean not null default false,        -- excluded from totals
  raw jsonb,
  unique (connection_id, external_id)
);

create table fin.balance_snapshots (
  account_id uuid not null references fin.accounts(id) on delete cascade,
  date date not null,
  current numeric, available numeric, credit_limit numeric,
  primary key (account_id, date)
);

-- amount: NEGATIVE = money out, POSITIVE = money in (providers normalize to this).
create table fin.transactions (
  id uuid primary key default gen_random_uuid(),
  connection_id uuid not null references fin.connections(id) on delete cascade,
  external_id text not null,
  account_id uuid not null references fin.accounts(id) on delete cascade,
  date date not null,
  authorized_date date,
  amount numeric not null,
  currency text,
  description text,                             -- raw description from the institution
  merchant text,
  logo_url text,
  category_provider text,                       -- canonical category from the provider (overwritten on sync)
  category_detailed text,                       -- provider's detailed category
  category_rule text,                           -- set by categorization rules (v0.2)
  category_user text,                           -- set by hand / annotations; never overwritten by sync
  is_transfer boolean not null default false,   -- between own accounts or a card payment: not spending
  pending boolean not null default false,
  payment_channel text,
  website text,
  note text,                                    -- user/agent annotation (v0.2)
  raw jsonb,
  updated_at timestamptz not null default now(),
  unique (connection_id, external_id)
);
create index on fin.transactions (date desc);
create index on fin.transactions (account_id, date desc);
create index on fin.transactions (category_provider);

create table fin.securities (
  id uuid primary key default gen_random_uuid(),
  provider text not null,
  external_id text not null,
  ticker text, name text, type text, isin text, cusip text,
  close_price numeric, close_price_as_of date, currency text,
  updated_at timestamptz not null default now(),
  unique (provider, external_id)
);

create table fin.holding_snapshots (
  account_id uuid not null references fin.accounts(id) on delete cascade,
  security_id uuid not null references fin.securities(id),
  date date not null,
  quantity numeric, price numeric, value numeric, cost_basis numeric, currency text,
  primary key (account_id, security_id, date)
);
create index on fin.holding_snapshots (date desc);

-- amount: NEGATIVE = cash out of the account (buy, fee), POSITIVE = cash in (sell, dividend).
create table fin.investment_transactions (
  id uuid primary key default gen_random_uuid(),
  connection_id uuid not null references fin.connections(id) on delete cascade,
  external_id text not null,
  account_id uuid not null references fin.accounts(id) on delete cascade,
  security_id uuid references fin.securities(id),
  date date not null,
  description text, type text, subtype text,
  quantity numeric, price numeric, amount numeric, fees numeric, currency text,
  unique (connection_id, external_id)
);
create index on fin.investment_transactions (date desc);

create table fin.recurring_streams (
  id uuid primary key default gen_random_uuid(),
  connection_id uuid not null references fin.connections(id) on delete cascade,
  external_id text not null,
  account_id uuid references fin.accounts(id) on delete cascade,
  direction text,                               -- outflow | inflow
  description text, merchant text, category text, frequency text,
  average_amount numeric, last_amount numeric,  -- signed: negative = outflow
  first_date date, last_date date, predicted_next_date date,
  is_active boolean, status text,
  updated_at timestamptz not null default now(),
  unique (connection_id, external_id)
);

create table fin.sync_runs (
  id bigserial primary key,
  kind text not null,                           -- connect | webhook | cron | refresh
  connection_id uuid references fin.connections(id) on delete set null,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  ok boolean,
  summary jsonb
);
create index on fin.sync_runs (kind, started_at desc);

-- Settings-aware helpers used by the views.
create or replace function fin.setting_text(k text, fallback text) returns text
language sql stable as $$ select coalesce((select value #>> '{}' from fin.settings where key = k), fallback) $$;
create or replace function fin.base_currency() returns text
language sql stable as $$ select fin.setting_text('base_currency', 'USD') $$;
create or replace function fin.local_today() returns date
language sql stable as $$ select (now() at time zone fin.setting_text('timezone', 'UTC'))::date $$;

-- Deny-by-default: RLS on, no policies. The app connects as the database owner.
do $$ declare t record; begin
  for t in select tablename from pg_tables where schemaname = 'fin' loop
    execute format('alter table fin.%I enable row level security', t.tablename);
  end loop;
end $$;

-- Supabase's API roles get nothing (guarded so this also runs on plain Postgres).
do $$ declare r text; begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select from pg_roles where rolname = r) then
      execute format('revoke all on schema fin, agent from %I', r);
    end if;
  end loop;
end $$;
