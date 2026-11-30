-- Private schema for data (not exposed by Supabase's Data API).
create schema if not exists fin;
-- Agent-facing read-only views.
create schema if not exists agent;

create table fin.items (
  id uuid primary key default gen_random_uuid(),
  plaid_item_id text unique not null,
  institution_id text,
  institution_name text,
  access_token_enc text not null,
  products text[] not null default '{}',
  tx_cursor text,
  status text not null default 'ok',
  error text,
  last_synced_at timestamptz,
  created_at timestamptz not null default now()
);

create table fin.accounts (
  id text primary key,                -- plaid account_id
  item_id uuid not null references fin.items(id) on delete cascade,
  name text, official_name text, mask text,
  type text, subtype text, currency text,
  current_balance numeric, available_balance numeric, credit_limit numeric,
  balance_updated_at timestamptz
);

create table fin.balance_snapshots (
  account_id text not null references fin.accounts(id) on delete cascade,
  date date not null,
  current numeric, available numeric, credit_limit numeric,
  primary key (account_id, date)
);

-- amount: NEGATIVE = money out of the account, POSITIVE = money in (Plaid's sign flipped).
create table fin.transactions (
  id text primary key,
  account_id text not null references fin.accounts(id) on delete cascade,
  date date not null,
  authorized_date date,
  amount numeric not null,
  currency text,
  name text,
  merchant_name text,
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

-- amount: NEGATIVE = cash out of the account (e.g. a buy), POSITIVE = cash in (sell, dividend).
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
  direction text,                     -- outflow | inflow
  description text, merchant_name text, category text, frequency text,
  average_amount numeric, last_amount numeric,
  first_date date, last_date date, predicted_next_date date,
  is_active boolean, status text,
  updated_at timestamptz not null default now()
);

create table fin.sync_runs (
  id bigserial primary key,
  kind text not null,                 -- link | webhook | cron | refresh
  item_id uuid references fin.items(id) on delete set null,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  ok boolean,
  summary jsonb
);
create index on fin.sync_runs (kind, started_at desc);

-- OAuth (single user)
create table fin.oauth_clients (
  client_id text primary key,
  client_name text,
  redirect_uris text[] not null,
  created_at timestamptz not null default now()
);
create table fin.oauth_codes (
  code_hash text primary key,
  client_id text not null references fin.oauth_clients(client_id) on delete cascade,
  redirect_uri text not null,
  code_challenge text not null,
  scope text, resource text,
  expires_at timestamptz not null,
  used boolean not null default false
);
create table fin.oauth_tokens (
  token_hash text primary key,
  kind text not null,                 -- access | refresh
  client_id text not null references fin.oauth_clients(client_id) on delete cascade,
  expires_at timestamptz not null,
  revoked boolean not null default false,
  created_at timestamptz not null default now()
);
create table fin.auth_failures (at timestamptz not null default now());
create index on fin.auth_failures (at);

-- Defense in depth: RLS on everything (no policies => Data API roles see nothing).
do $$ declare t record; begin
  for t in select tablename from pg_tables where schemaname = 'fin' loop
    execute format('alter table fin.%I enable row level security', t.tablename);
  end loop;
end $$;
