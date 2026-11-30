-- Open Ledger schema. Tables live in `fin` (not exposed by Supabase's Data API).
create schema if not exists fin;
create schema if not exists agent;

-- Owners allowed to use this deployment (populated on first login from OWNER_EMAILS).
create table fin.members (
  user_id uuid primary key,
  email text not null unique,
  created_at timestamptz not null default now()
);

create table fin.items (
  id uuid primary key default gen_random_uuid(),
  plaid_item_id text unique not null,
  institution_id text,
  institution_name text,
  access_token_enc text not null,
  tx_cursor text,
  status text not null default 'ok',          -- ok | login_required | error
  error text,
  sync_lease uuid,                              -- holder of the current sync lease
  sync_lease_until timestamptz,
  sync_requested_at timestamptz,                -- a sync was asked for while another was running
  last_synced_at timestamptz,
  created_at timestamptz not null default now()
);

create table fin.accounts (
  id text primary key,                          -- Plaid account_id
  item_id uuid not null references fin.items(id) on delete cascade,
  name text, official_name text, mask text,
  type text, subtype text, currency text,
  current_balance numeric, available_balance numeric, credit_limit numeric,
  balance_updated_at timestamptz,
  hidden boolean not null default false
);

create table fin.balance_snapshots (
  account_id text not null references fin.accounts(id) on delete cascade,
  date date not null,
  current numeric, available numeric, credit_limit numeric,
  primary key (account_id, date)
);

-- amount: NEGATIVE = money out, POSITIVE = money in (Plaid's sign flipped).
create table fin.transactions (
  id text primary key,
  account_id text not null references fin.accounts(id) on delete cascade,
  date date not null,
  authorized_date date,
  amount numeric not null,
  currency text,
  name text,
  merchant_name text,
  logo_url text,
  category text,
  category_detailed text,
  pending boolean not null default false,
  payment_channel text,
  website text,
  updated_at timestamptz not null default now()
);
create index on fin.transactions (date desc);
create index on fin.transactions (account_id, date desc);
create index on fin.transactions (category);

create table fin.securities (
  id text primary key,
  ticker text, name text, type text, isin text, cusip text,
  close_price numeric, close_price_as_of date, currency text,
  updated_at timestamptz not null default now()
);

create table fin.holding_snapshots (
  account_id text not null references fin.accounts(id) on delete cascade,
  security_id text not null references fin.securities(id),
  date date not null,
  quantity numeric, price numeric, value numeric, cost_basis numeric, currency text,
  primary key (account_id, security_id, date)
);
create index on fin.holding_snapshots (date desc);

-- amount: NEGATIVE = cash out of the account (buy, fee), POSITIVE = cash in (sell, dividend).
create table fin.investment_transactions (
  id text primary key,
  account_id text not null references fin.accounts(id) on delete cascade,
  security_id text references fin.securities(id),
  date date not null,
  name text, type text, subtype text,
  quantity numeric, price numeric, amount numeric, fees numeric, currency text
);
create index on fin.investment_transactions (date desc);

create table fin.recurring_streams (
  id text primary key,
  item_id uuid not null references fin.items(id) on delete cascade,
  account_id text references fin.accounts(id) on delete cascade,
  direction text,                               -- outflow | inflow
  description text, merchant_name text, category text, frequency text,
  average_amount numeric, last_amount numeric,
  first_date date, last_date date, predicted_next_date date,
  is_active boolean, status text,
  updated_at timestamptz not null default now()
);

create table fin.sync_runs (
  id bigserial primary key,
  kind text not null,                           -- link | webhook | cron | refresh
  item_id uuid references fin.items(id) on delete set null,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  ok boolean,
  summary jsonb
);
create index on fin.sync_runs (kind, started_at desc);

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
