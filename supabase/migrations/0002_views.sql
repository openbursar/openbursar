-- Agent-facing views: the stable read surface for both the dashboard and MCP tools.
-- Liabilities count negative toward net worth.
create or replace function fin.signed_balance(t text, v numeric) returns numeric
language sql immutable as $$ select case when t in ('credit','loan') then -coalesce(v,0) else coalesce(v,0) end $$;

create or replace view agent.accounts as
select a.id as account_id, i.institution_name as institution, a.name, a.mask, a.type, a.subtype,
       a.current_balance, a.available_balance, a.credit_limit, a.currency,
       fin.signed_balance(a.type, a.current_balance) as net_worth_contribution,
       a.hidden, i.id as item_id, i.status as connection_status, i.last_synced_at
from fin.accounts a join fin.items i on i.id = a.item_id;

create or replace view agent.transactions as
select t.id, t.date, t.authorized_date, t.amount, t.currency,
       coalesce(t.merchant_name, t.name) as merchant, t.name as description, t.logo_url,
       t.category, t.category_detailed, t.pending, t.payment_channel,
       t.account_id, a.name as account, a.mask as account_mask, i.institution_name as institution
from fin.transactions t join fin.accounts a on a.id = t.account_id join fin.items i on i.id = a.item_id;

create or replace view agent.balance_history as
select s.date, s.account_id, a.name as account, a.type, s.current, s.available,
       fin.signed_balance(a.type, s.current) as net_worth_contribution
from fin.balance_snapshots s join fin.accounts a on a.id = s.account_id;

-- Carry each account's last known balance forward so a missed snapshot doesn't dip the total.
-- Hidden accounts are excluded everywhere totals are computed.
create or replace view agent.net_worth_daily as
with days as (select distinct date from fin.balance_snapshots),
filled as (
  select d.date, a.id, a.type, (
    select s.current from fin.balance_snapshots s
    where s.account_id = a.id and s.date <= d.date order by s.date desc limit 1) as current
  from days d cross join fin.accounts a
  where not a.hidden
)
select date,
       sum(case when type not in ('credit','loan') then coalesce(current,0) else 0 end) as assets,
       sum(case when type in ('credit','loan') then coalesce(current,0) else 0 end) as liabilities,
       sum(fin.signed_balance(type, current)) as net_worth
from filled group by date;

create or replace view agent.holdings as
with latest as (select account_id, max(date) as date from fin.holding_snapshots group by account_id)
select h.date as as_of, h.account_id, a.name as account, i.institution_name as institution,
       s.ticker, s.name as security, s.type as security_type,
       h.quantity, h.price, h.value, h.cost_basis,
       h.value - h.cost_basis as unrealized_gain, h.currency
from fin.holding_snapshots h
join latest l on l.account_id = h.account_id and l.date = h.date
join fin.securities s on s.id = h.security_id
join fin.accounts a on a.id = h.account_id join fin.items i on i.id = a.item_id;

create or replace view agent.holding_history as
select h.date, h.account_id, a.name as account, s.ticker, s.name as security, s.type as security_type,
       h.quantity, h.price, h.value, h.cost_basis
from fin.holding_snapshots h join fin.securities s on s.id = h.security_id join fin.accounts a on a.id = h.account_id;

-- Per account per day, using the account's latest snapshot on or before that day (carry-forward).
create or replace view agent.portfolio_value_daily as
with days as (select distinct date from fin.holding_snapshots),
accts as (select distinct account_id from fin.holding_snapshots),
pick as (
  select d.date, x.account_id,
         (select max(h.date) from fin.holding_snapshots h where h.account_id = x.account_id and h.date <= d.date) as snap_date
  from days d cross join accts x
)
select p.date, p.account_id, a.name as account, sum(h.value) as value, sum(h.cost_basis) as cost_basis
from pick p
join fin.holding_snapshots h on h.account_id = p.account_id and h.date = p.snap_date
join fin.accounts a on a.id = p.account_id
where not a.hidden
group by p.date, p.account_id, a.name;

create or replace view agent.investment_transactions as
select t.id, t.date, t.type, t.subtype, t.name as description, s.ticker, s.name as security,
       t.quantity, t.price, t.amount, t.fees, t.currency, t.account_id, a.name as account
from fin.investment_transactions t join fin.accounts a on a.id = t.account_id
left join fin.securities s on s.id = t.security_id;

create or replace view agent.recurring as
select r.id, r.direction, coalesce(r.merchant_name, r.description) as merchant, r.description,
       r.category, r.frequency, r.average_amount, r.last_amount, r.first_date, r.last_date,
       r.predicted_next_date, r.is_active, r.status, r.account_id, a.name as account
from fin.recurring_streams r left join fin.accounts a on a.id = r.account_id;
