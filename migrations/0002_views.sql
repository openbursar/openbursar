-- Agent-facing views: the stable, documented read surface for the dashboard, MCP tools and query_sql.
-- Port of supabase/migrations/0002_views.sql (+ the agent.transactions override from 0004).
-- Contract: amounts are DECIMAL DOLLARS (the tables store integer cents; every view divides by 100.0).
-- amount < 0 = money out. Totals (net worth, spending) only include the base currency (setting base_currency,
-- default USD) and non-hidden accounts. Booleans are 0/1.
--
-- SQLite has no user functions, so the Postgres helpers are inlined:
--   fin.signed_balance(t, v)  ->  case when t in ('credit','loan') then -coalesce(v,0) else coalesce(v,0) end
--   fin.base_currency()       ->  (select coalesce((select json_extract(value,'$') from fin_settings where key='base_currency'),'USD'))
-- lib/sql-sandbox.ts AGENT_VIEWS must list exactly the agent_* views below (CI test).

create view agent_accounts as
select a.id as account_id, c.institution_name as institution, a.name, a.mask, a.type, a.subtype,
       a.current_balance_cents / 100.0 as current_balance, a.available_balance_cents / 100.0 as available_balance,
       a.credit_limit_cents / 100.0 as credit_limit, a.currency,
       case when a.type in ('credit','loan') then -coalesce(a.current_balance_cents,0) else coalesce(a.current_balance_cents,0) end / 100.0 as net_worth_contribution,
       a.hidden,
       coalesce(a.currency, (select coalesce((select json_extract(value,'$') from fin_settings where key='base_currency'),'USD')))
         = (select coalesce((select json_extract(value,'$') from fin_settings where key='base_currency'),'USD')) as in_base_currency,
       c.id as connection_id, c.provider, c.status as connection_status, c.last_synced_at
from fin_accounts a join fin_connections c on c.id = a.connection_id
where c.status <> 'disconnected' or exists (select 1 from fin_balance_snapshots s where s.account_id = a.id);

create view agent_transactions as
select t.id, t.date, t.authorized_date, t.amount_cents / 100.0 as amount, t.currency,
       coalesce(t.merchant, t.description) as merchant, t.description, t.logo_url,
       coalesce(t.category_user, t.category_rule, t.category_provider, 'UNCATEGORIZED') as category,
       t.category_detailed, coalesce(t.is_transfer_rule, t.is_transfer) as is_transfer, t.pending, t.payment_channel, t.note,
       t.account_id, a.name as account, a.mask as account_mask, c.institution_name as institution
from fin_transactions t join fin_accounts a on a.id = t.account_id join fin_connections c on c.id = t.connection_id;

create view agent_balance_history as
select s.date, s.account_id, a.name as account, a.type, a.currency, s.current_cents / 100.0 as current, s.available_cents / 100.0 as available,
       case when a.type in ('credit','loan') then -coalesce(s.current_cents,0) else coalesce(s.current_cents,0) end / 100.0 as net_worth_contribution
from fin_balance_snapshots s join fin_accounts a on a.id = s.account_id;

-- Carry each account's last known balance forward so a missed snapshot doesn't dip the total.
create view agent_net_worth_daily as
with days as (select distinct date from fin_balance_snapshots),
filled as (
  select d.date, a.type, (
    select s.current_cents from fin_balance_snapshots s
    where s.account_id = a.id and s.date <= d.date order by s.date desc limit 1) as current_cents
  from days d cross join fin_accounts a
  where not a.hidden
    and coalesce(a.currency, (select coalesce((select json_extract(value,'$') from fin_settings where key='base_currency'),'USD')))
        = (select coalesce((select json_extract(value,'$') from fin_settings where key='base_currency'),'USD'))
)
select date,
       sum(case when type not in ('credit','loan') then coalesce(current_cents,0) else 0 end) / 100.0 as assets,
       sum(case when type in ('credit','loan') then coalesce(current_cents,0) else 0 end) / 100.0 as liabilities,
       sum(case when type in ('credit','loan') then -coalesce(current_cents,0) else coalesce(current_cents,0) end) / 100.0 as net_worth
from filled group by date;

create view agent_holdings as
with latest as (select account_id, max(date) as date from fin_holding_snapshots group by account_id)
select h.date as as_of, h.account_id, a.name as account, c.institution_name as institution,
       s.ticker, s.name as security, s.type as security_type,
       h.quantity, h.price, h.value_cents / 100.0 as value, h.cost_basis_cents / 100.0 as cost_basis,
       (h.value_cents - h.cost_basis_cents) / 100.0 as unrealized_gain, h.currency
from fin_holding_snapshots h
join latest l on l.account_id = h.account_id and l.date = h.date
join fin_securities s on s.id = h.security_id
join fin_accounts a on a.id = h.account_id join fin_connections c on c.id = a.connection_id
where not a.hidden;

create view agent_holding_history as
select h.date, h.account_id, a.name as account, s.ticker, s.name as security, s.type as security_type,
       h.quantity, h.price, h.value_cents / 100.0 as value, h.cost_basis_cents / 100.0 as cost_basis
from fin_holding_snapshots h join fin_securities s on s.id = h.security_id join fin_accounts a on a.id = h.account_id;

-- Per account per day, using the account's latest snapshot on or before that day (carry-forward).
create view agent_portfolio_value_daily as
with days as (select distinct date from fin_holding_snapshots),
accts as (select distinct account_id from fin_holding_snapshots),
pick as (
  select d.date, x.account_id,
         (select max(h.date) from fin_holding_snapshots h where h.account_id = x.account_id and h.date <= d.date) as snap_date
  from days d cross join accts x
)
select p.date, p.account_id, a.name as account, sum(h.value_cents) / 100.0 as value, sum(h.cost_basis_cents) / 100.0 as cost_basis
from pick p
join fin_holding_snapshots h on h.account_id = p.account_id and h.date = p.snap_date
join fin_accounts a on a.id = p.account_id
where not a.hidden
group by p.date, p.account_id, a.name;

create view agent_investment_transactions as
select t.id, t.date, t.type, t.subtype, t.description, s.ticker, s.name as security,
       t.quantity, t.price, t.amount_cents / 100.0 as amount, t.fees_cents / 100.0 as fees, t.currency, t.account_id, a.name as account
from fin_investment_transactions t join fin_accounts a on a.id = t.account_id
left join fin_securities s on s.id = t.security_id;

create view agent_recurring as
select r.id, r.direction, coalesce(r.merchant, r.description) as merchant, r.description,
       r.category, r.frequency, r.average_amount_cents / 100.0 as average_amount, r.last_amount_cents / 100.0 as last_amount,
       r.first_date, r.last_date, r.predicted_next_date, r.is_active, r.status, r.account_id, a.name as account
from fin_recurring_streams r left join fin_accounts a on a.id = r.account_id;
