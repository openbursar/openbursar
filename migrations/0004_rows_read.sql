-- D1 bills by ROWS READ, so every query must be an index seek or a bounded scan. Measured with tests/perf/d1-cost.ts
-- (`npm run perf:d1`): on ~3k transactions / 8k balance snapshots / 11k holding snapshots, agent_portfolio_value_daily alone
-- read 18M rows per call (days x accounts, each re-aggregating a full group scan). Views keep their exact output.

-- (account_id, date): "latest snapshot on or before d for this account" is one seek (the primary key has security_id in between).
create index fin_holding_snapshots_account_date on fin_holding_snapshots (account_id, date);
-- Distinct dates / min(date) / date-range scans over snapshots without reading every account's whole history.
create index fin_balance_snapshots_date on fin_balance_snapshots (date);

drop view agent_holdings;
-- Latest snapshot per account: a max(date) seek per account, then only that day's positions (was: group-by over every snapshot).
create view agent_holdings as
select h.date as as_of, h.account_id, a.name as account, c.institution_name as institution,
       s.ticker, s.name as security, s.type as security_type,
       h.quantity, h.price, h.value_cents / 100.0 as value, h.cost_basis_cents / 100.0 as cost_basis,
       (h.value_cents - h.cost_basis_cents) / 100.0 as unrealized_gain, h.currency
from fin_accounts a
cross join fin_holding_snapshots h indexed by fin_holding_snapshots_account_date
cross join fin_connections c
cross join fin_securities s
where not a.hidden
  and h.account_id = a.id
  and h.date = (select max(x.date) from fin_holding_snapshots x where x.account_id = a.id)
  and c.id = a.connection_id
  and s.id = h.security_id;

drop view agent_portfolio_value_daily;
-- Per account per day, using the account's latest snapshot on or before that day (carry-forward).
-- `days` walks the distinct snapshot dates with one index seek per date (skip scan) instead of scanning every row.
-- CROSS JOIN + INDEXED BY pin the plan (days -> accounts -> that day's rows): D1 has no ANALYZE statistics, and without
-- them SQLite picks a full scan of fin_holding_snapshots for the join (measured: 18M rows read per call).
create view agent_portfolio_value_daily as
with recursive walk(date) as (
  select min(date) from fin_holding_snapshots
  union all
  select (select min(h.date) from fin_holding_snapshots h where h.date > walk.date) from walk where walk.date is not null
),
days as (select date from walk where date is not null),
accts as (select a.id as account_id from fin_accounts a where not a.hidden and exists (select 1 from fin_holding_snapshots h where h.account_id = a.id))
select d.date, x.account_id, a.name as account, sum(h.value_cents) / 100.0 as value, sum(h.cost_basis_cents) / 100.0 as cost_basis
from days d
cross join accts x
cross join fin_holding_snapshots h indexed by fin_holding_snapshots_account_date
cross join fin_accounts a
where h.account_id = x.account_id
  and h.date = (select max(h2.date) from fin_holding_snapshots h2 where h2.account_id = x.account_id and h2.date <= d.date)
  and a.id = x.account_id
group by d.date, x.account_id, a.name;

drop view agent_net_worth_daily;
-- Carry each account's last known balance forward so a missed snapshot doesn't dip the total.
-- Same skip-scan for the distinct dates (needs fin_balance_snapshots_date).
create view agent_net_worth_daily as
with recursive walk(date) as (
  select min(date) from fin_balance_snapshots
  union all
  select (select min(s.date) from fin_balance_snapshots s where s.date > walk.date) from walk where walk.date is not null
),
days as (select date from walk where date is not null),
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
