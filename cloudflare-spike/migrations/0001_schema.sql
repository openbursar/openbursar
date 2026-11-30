-- OpenBursar on D1 (SQLite). Port of supabase/migrations/0001_schema.sql + 0002_views.sql.
-- Naming: no schemas in SQLite, so  fin.<t> -> fin_<t>  (tables)  and  agent.<v> -> agent_<v>  (views).
-- Type mapping: uuid -> text (lower(hex(randomblob(16))) default), timestamptz -> text ISO-8601 UTC,
--   date -> text 'YYYY-MM-DD', numeric -> real (see notes: float, not exact), boolean -> integer 0/1,
--   jsonb -> text (json1 functions: json_extract, json_each), bigserial -> integer primary key autoincrement.

create table fin_settings (
  key text primary key,
  value text,                                   -- JSON text
  secret_enc text,
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

create table fin_members (
  user_id text primary key,                     -- stable owner id from the login provider (e.g. 'github:12345')
  email text unique,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

create table fin_connections (
  id text primary key default (lower(hex(randomblob(16)))),
  provider text not null,
  external_id text not null,
  institution_name text,
  secret_enc text,
  cursor text,                                  -- JSON text
  status text not null default 'ok',
  error text,
  expires_at text,
  sync_lease text,
  sync_lease_until text,
  sync_requested_at text,
  last_synced_at text,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  unique (provider, external_id)
);

create table fin_accounts (
  id text primary key default (lower(hex(randomblob(16)))),
  connection_id text not null references fin_connections(id) on delete cascade,
  external_id text not null,
  name text, official_name text, mask text,
  type text, subtype text, currency text,
  current_balance real, available_balance real, credit_limit real,
  balance_updated_at text,
  hidden integer not null default 0,
  raw text,
  unique (connection_id, external_id)
);

create table fin_balance_snapshots (
  account_id text not null references fin_accounts(id) on delete cascade,
  date text not null,
  current real, available real, credit_limit real,
  primary key (account_id, date)
) without rowid;

create table fin_transactions (
  id text primary key default (lower(hex(randomblob(16)))),
  connection_id text not null references fin_connections(id) on delete cascade,
  external_id text not null,
  account_id text not null references fin_accounts(id) on delete cascade,
  date text not null,
  authorized_date text,
  amount real not null,
  currency text,
  description text, merchant text, logo_url text,
  category_provider text, category_detailed text, category_rule text, category_user text,
  is_transfer integer not null default 0,
  pending integer not null default 0,
  payment_channel text, website text, note text, raw text,
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  unique (connection_id, external_id)
);
create index fin_transactions_date on fin_transactions (date desc);
create index fin_transactions_account_date on fin_transactions (account_id, date desc);
create index fin_transactions_cat on fin_transactions (category_provider);

create table fin_securities (
  id text primary key default (lower(hex(randomblob(16)))),
  provider text not null, external_id text not null,
  ticker text, name text, type text, isin text, cusip text,
  close_price real, close_price_as_of text, currency text,
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  unique (provider, external_id)
);

create table fin_holding_snapshots (
  account_id text not null references fin_accounts(id) on delete cascade,
  security_id text not null references fin_securities(id),
  date text not null,
  quantity real, price real, value real, cost_basis real, currency text,
  primary key (account_id, security_id, date)
) without rowid;
create index fin_holding_snapshots_date on fin_holding_snapshots (date desc);

create table fin_investment_transactions (
  id text primary key default (lower(hex(randomblob(16)))),
  connection_id text not null references fin_connections(id) on delete cascade,
  external_id text not null,
  account_id text not null references fin_accounts(id) on delete cascade,
  security_id text references fin_securities(id),
  date text not null,
  description text, type text, subtype text,
  quantity real, price real, amount real, fees real, currency text,
  unique (connection_id, external_id)
);

create table fin_recurring_streams (
  id text primary key default (lower(hex(randomblob(16)))),
  connection_id text not null references fin_connections(id) on delete cascade,
  external_id text not null,
  account_id text references fin_accounts(id) on delete cascade,
  direction text, description text, merchant text, category text, frequency text,
  average_amount real, last_amount real,
  first_date text, last_date text, predicted_next_date text,
  is_active integer, status text,
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  unique (connection_id, external_id)
);

create table fin_sync_runs (
  id integer primary key autoincrement,
  kind text not null,
  connection_id text references fin_connections(id) on delete set null,
  started_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  finished_at text, ok integer, summary text
);
create index fin_sync_runs_kind on fin_sync_runs (kind, started_at desc);

-- ---------------------------------------------------------------------------------------------
-- Agent views. The only surface query_sql may touch. Helper functions are inlined (SQLite has no
-- user-defined SQL functions):
--   fin.signed_balance(t, v)  ->  case when t in ('credit','loan') then -coalesce(v,0) else coalesce(v,0) end
--   fin.base_currency()       ->  (select coalesce((select json_extract(value,'$') from fin_settings where key='base_currency'),'USD'))
-- ---------------------------------------------------------------------------------------------
create view agent_accounts as
select a.id as account_id, c.institution_name as institution, a.name, a.mask, a.type, a.subtype,
       a.current_balance, a.available_balance, a.credit_limit, a.currency,
       case when a.type in ('credit','loan') then -coalesce(a.current_balance,0) else coalesce(a.current_balance,0) end as net_worth_contribution,
       a.hidden,
       coalesce(a.currency, (select coalesce((select json_extract(value,'$') from fin_settings where key='base_currency'),'USD')))
         = (select coalesce((select json_extract(value,'$') from fin_settings where key='base_currency'),'USD')) as in_base_currency,
       c.id as connection_id, c.provider, c.status as connection_status, c.last_synced_at
from fin_accounts a join fin_connections c on c.id = a.connection_id
where c.status <> 'disconnected' or exists (select 1 from fin_balance_snapshots s where s.account_id = a.id);

create view agent_transactions as
select t.id, t.date, t.authorized_date, t.amount, t.currency,
       coalesce(t.merchant, t.description) as merchant, t.description, t.logo_url,
       coalesce(t.category_user, t.category_rule, t.category_provider, 'UNCATEGORIZED') as category,
       t.category_detailed, t.is_transfer, t.pending, t.payment_channel, t.note,
       t.account_id, a.name as account, a.mask as account_mask, c.institution_name as institution
from fin_transactions t join fin_accounts a on a.id = t.account_id join fin_connections c on c.id = t.connection_id;

create view agent_balance_history as
select s.date, s.account_id, a.name as account, a.type, a.currency, s.current, s.available,
       case when a.type in ('credit','loan') then -coalesce(s.current,0) else coalesce(s.current,0) end as net_worth_contribution
from fin_balance_snapshots s join fin_accounts a on a.id = s.account_id;

-- Carry each account's last known balance forward (same logic as Postgres; correlated subquery works in SQLite).
create view agent_net_worth_daily as
with days as (select distinct date from fin_balance_snapshots),
filled as (
  select d.date, a.type, (
    select s.current from fin_balance_snapshots s
    where s.account_id = a.id and s.date <= d.date order by s.date desc limit 1) as current
  from days d cross join fin_accounts a
  where not a.hidden
    and coalesce(a.currency, (select coalesce((select json_extract(value,'$') from fin_settings where key='base_currency'),'USD')))
        = (select coalesce((select json_extract(value,'$') from fin_settings where key='base_currency'),'USD'))
)
select date,
       sum(case when type not in ('credit','loan') then coalesce(current,0) else 0 end) as assets,
       sum(case when type in ('credit','loan') then coalesce(current,0) else 0 end) as liabilities,
       sum(case when type in ('credit','loan') then -coalesce(current,0) else coalesce(current,0) end) as net_worth
from filled group by date;

create view agent_holdings as
with latest as (select account_id, max(date) as date from fin_holding_snapshots group by account_id)
select h.date as as_of, h.account_id, a.name as account, c.institution_name as institution,
       s.ticker, s.name as security, s.type as security_type,
       h.quantity, h.price, h.value, h.cost_basis,
       h.value - h.cost_basis as unrealized_gain, h.currency
from fin_holding_snapshots h
join latest l on l.account_id = h.account_id and l.date = h.date
join fin_securities s on s.id = h.security_id
join fin_accounts a on a.id = h.account_id join fin_connections c on c.id = a.connection_id
where not a.hidden;

create view agent_holding_history as
select h.date, h.account_id, a.name as account, s.ticker, s.name as security, s.type as security_type,
       h.quantity, h.price, h.value, h.cost_basis
from fin_holding_snapshots h join fin_securities s on s.id = h.security_id join fin_accounts a on a.id = h.account_id;

create view agent_investment_transactions as
select t.id, t.date, t.type, t.subtype, t.description, s.ticker, s.name as security,
       t.quantity, t.price, t.amount, t.fees, t.currency, t.account_id, a.name as account
from fin_investment_transactions t join fin_accounts a on a.id = t.account_id
left join fin_securities s on s.id = t.security_id;

create view agent_recurring as
select r.id, r.direction, coalesce(r.merchant, r.description) as merchant, r.description,
       r.category, r.frequency, r.average_amount, r.last_amount, r.first_date, r.last_date,
       r.predicted_next_date, r.is_active, r.status, r.account_id, a.name as account
from fin_recurring_streams r left join fin_accounts a on a.id = r.account_id;
