-- OpenBursar on D1 (SQLite). Port of supabase/migrations/0001_schema.sql (+ the tables of 0004).
-- Conventions
--   * No schemas in SQLite: fin.<t> -> fin_<t> (private tables), agent.<v> -> agent_<v> (views, see 0002).
--     EVERY table must start with fin_ (or be a D1/SQLite internal): lib/sql-sandbox.ts relies on it and a CI test enforces it.
--   * ids are TEXT uuid-v4 (defaulted in SQL; the app also generates them with crypto.randomUUID()).
--   * money is INTEGER cents (*_cents). Prices per unit and quantities stay REAL. The agent_* views expose dollars.
--   * dates are TEXT 'YYYY-MM-DD'; timestamps are TEXT ISO-8601 UTC; lease columns are INTEGER epoch milliseconds.
--   * booleans are INTEGER 0/1; json is TEXT (json_extract / json_each).

-- Key/value settings. Secrets (provider keys) are stored encrypted in secret_enc.
create table fin_settings (
  key text primary key,
  value text,                                   -- JSON text
  secret_enc text,
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- One row per linked login at a provider (a Plaid Item, a SimpleFIN token, a CSV source, ...).
create table fin_connections (
  id text primary key default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  provider text not null,                       -- plaid | demo | simplefin | csv | snaptrade | manual
  external_id text not null,                    -- provider's id for this connection
  institution_name text,
  secret_enc text,                              -- provider credential (encrypted); null for demo/manual
  cursor text,                                  -- JSON text, opaque to core; owned by the provider
  status text not null default 'ok',            -- ok | needs_reauth | error | disconnected
  error text,
  expires_at text,                              -- consent expiry (EU providers)
  sync_lease text,                              -- random id of the holder
  sync_lease_until integer,                     -- epoch ms
  sync_requested_at integer,                    -- epoch ms
  last_synced_at text,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  unique (provider, external_id)
);

create table fin_accounts (
  id text primary key default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  connection_id text not null references fin_connections(id) on delete cascade,
  external_id text not null,
  name text, official_name text, mask text,
  type text,                                    -- depository | credit | loan | investment | other
  subtype text,
  currency text,
  current_balance_cents integer, available_balance_cents integer, credit_limit_cents integer,
  balance_updated_at text,
  hidden integer not null default 0,            -- excluded from totals
  raw text,
  unique (connection_id, external_id)
);

create table fin_balance_snapshots (
  account_id text not null references fin_accounts(id) on delete cascade,
  date text not null,
  current_cents integer, available_cents integer, credit_limit_cents integer,
  primary key (account_id, date)
) without rowid;

-- amount_cents: NEGATIVE = money out, POSITIVE = money in (providers normalize to this).
create table fin_transactions (
  id text primary key default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  connection_id text not null references fin_connections(id) on delete cascade,
  external_id text not null,
  account_id text not null references fin_accounts(id) on delete cascade,
  date text not null,
  authorized_date text,
  amount_cents integer not null,
  currency text,
  description text,                             -- raw description from the institution
  merchant text,
  logo_url text,
  category_provider text,                       -- canonical category from the provider (overwritten on sync)
  category_detailed text,                       -- provider's detailed category
  category_rule text,                           -- set by categorization rules
  category_user text,                           -- set by hand / annotations; never overwritten by sync
  is_transfer integer not null default 0,       -- between own accounts or a card payment: not spending
  is_transfer_rule integer,                     -- NULL = no rule applies (provider value stands); 0/1 = a rule decided
  pending integer not null default 0,
  payment_channel text,
  website text,
  note text,                                    -- user/agent annotation
  raw text,                                     -- not populated by sync (size/CPU); kept for manual imports
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  unique (connection_id, external_id)
);
create index fin_transactions_date on fin_transactions (date desc);
create index fin_transactions_account_date on fin_transactions (account_id, date desc);
create index fin_transactions_category on fin_transactions (category_provider);

create table fin_securities (
  id text primary key default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  provider text not null,
  external_id text not null,
  ticker text, name text, type text, isin text, cusip text,
  close_price real, close_price_as_of text, currency text,
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  unique (provider, external_id)
);

create table fin_holding_snapshots (
  account_id text not null references fin_accounts(id) on delete cascade,
  security_id text not null references fin_securities(id),
  date text not null,
  quantity real, price real, value_cents integer, cost_basis_cents integer, currency text,
  primary key (account_id, security_id, date)
) without rowid;
create index fin_holding_snapshots_date on fin_holding_snapshots (date desc);

-- amount_cents: NEGATIVE = cash out of the account (buy, fee), POSITIVE = cash in (sell, dividend).
create table fin_investment_transactions (
  id text primary key default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  connection_id text not null references fin_connections(id) on delete cascade,
  external_id text not null,
  account_id text not null references fin_accounts(id) on delete cascade,
  security_id text references fin_securities(id),
  date text not null,
  description text, type text, subtype text,
  quantity real, price real, amount_cents integer, fees_cents integer, currency text,
  unique (connection_id, external_id)
);
create index fin_investment_transactions_date on fin_investment_transactions (date desc);

create table fin_recurring_streams (
  id text primary key default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  connection_id text not null references fin_connections(id) on delete cascade,
  external_id text not null,
  account_id text references fin_accounts(id) on delete cascade,
  direction text,                               -- outflow | inflow
  description text, merchant text, category text, frequency text,
  average_amount_cents integer, last_amount_cents integer,   -- signed: negative = outflow
  first_date text, last_date text, predicted_next_date text,
  is_active integer, status text,
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  unique (connection_id, external_id)
);

create table fin_sync_runs (
  id integer primary key autoincrement,
  kind text not null,                           -- connect | webhook | cron | refresh
  connection_id text references fin_connections(id) on delete set null,
  started_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  finished_at text,
  ok integer,
  summary text                                  -- JSON text
);
create index fin_sync_runs_kind on fin_sync_runs (kind, started_at desc);

-- Categorization rules.
--   match:  JSON object, all present keys must hold (AND): merchant_contains, description_contains,
--           amount_min / amount_max (dollars, compared with the SIGNED amount), account_id, provider_category.
--           An empty match matches nothing (never "everything").
--   action: JSON object: category (key from lib/categories.ts), is_transfer (boolean).
--   Precedence: lower priority wins, ties by created_at then id; each action key resolves independently.
create table fin_rules (
  id text primary key default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  name text not null,
  enabled integer not null default 1,
  priority integer not null default 100,
  match text not null default '{}' check (json_valid(match) and json_type(match) = 'object'),
  action text not null default '{}' check (json_valid(action) and json_type(action) = 'object'),
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Saved queries: a named, parameterized, read-only SELECT over the agent_* views (MCP tool q_<slug> / dashboard card).
-- Parameters are referenced as $1, $2, ... in the order of the params array; always real bind parameters.
-- params: [{ "name", "type": "text|number|date", "required", "default", "description" }]
create table fin_saved_queries (
  id text primary key default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  slug text not null unique check (length(slug) between 1 and 48 and slug not glob '*[^a-z0-9_]*'),
  title text not null,
  description text not null default '',
  sql text not null,
  params text not null default '[]' check (json_valid(params) and json_type(params) = 'array'),
  expose_as_tool integer not null default 0,
  show_on_dashboard integer not null default 0,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Owner login (passkeys). Written by the auth code, not by sync. fin_owner has at most one row; credentials reference it.
create table fin_owner (
  user_id text primary key,                     -- stable owner id (random uuid minted at claim time)
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

create table fin_passkeys (
  credential_id text primary key,               -- base64url
  user_id text not null references fin_owner(user_id) on delete cascade,
  public_key text not null,                     -- base64url COSE key
  counter integer not null default 0,
  transports text,                              -- JSON array
  device_type text,                             -- singleDevice | multiDevice
  backed_up integer not null default 0,
  label text,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_used_at text
);
