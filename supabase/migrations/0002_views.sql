-- Agent-facing views: the stable, documented read surface for the dashboard, MCP tools and extensions.
-- Conventions: amount < 0 = money out. Totals (net worth, spending) only include the base currency
-- (fin.base_currency(), default USD) and non-hidden accounts.

create or replace function fin.signed_balance(t text, v numeric) returns numeric
language sql immutable as $$ select case when t in ('credit','loan') then -coalesce(v,0) else coalesce(v,0) end $$;

create or replace view agent.accounts as
select a.id as account_id, c.institution_name as institution, a.name, a.mask, a.type, a.subtype,
       a.current_balance, a.available_balance, a.credit_limit, a.currency,
       fin.signed_balance(a.type, a.current_balance) as net_worth_contribution,
       a.hidden, coalesce(a.currency, fin.base_currency()) = fin.base_currency() as in_base_currency,
       c.id as connection_id, c.provider, c.status as connection_status, c.last_synced_at
from fin.accounts a join fin.connections c on c.id = a.connection_id
where c.status <> 'disconnected' or exists (select 1 from fin.balance_snapshots s where s.account_id = a.id);
comment on view agent.accounts is 'All accounts with latest balances. net_worth_contribution is negative for credit/loan.';

create or replace view agent.transactions as
select t.id, t.date, t.authorized_date, t.amount, t.currency,
       coalesce(t.merchant, t.description) as merchant, t.description, t.logo_url,
       coalesce(t.category_user, t.category_rule, t.category_provider, 'UNCATEGORIZED') as category,
       t.category_detailed, t.is_transfer, t.pending, t.payment_channel, t.note,
       t.account_id, a.name as account, a.mask as account_mask, c.institution_name as institution
from fin.transactions t join fin.accounts a on a.id = t.account_id join fin.connections c on c.id = t.connection_id;
comment on view agent.transactions is 'amount < 0 = money out. is_transfer marks moves between own accounts and card payments (not spending).';

create or replace view agent.balance_history as
select s.date, s.account_id, a.name as account, a.type, a.currency, s.current, s.available,
       fin.signed_balance(a.type, s.current) as net_worth_contribution
from fin.balance_snapshots s join fin.accounts a on a.id = s.account_id;

-- Carry each account's last known balance forward so a missed snapshot doesn't dip the total.
create or replace view agent.net_worth_daily as
with days as (select distinct date from fin.balance_snapshots),
filled as (
  select d.date, a.type, (
    select s.current from fin.balance_snapshots s
    where s.account_id = a.id and s.date <= d.date order by s.date desc limit 1) as current
  from days d cross join fin.accounts a
  where not a.hidden and coalesce(a.currency, fin.base_currency()) = fin.base_currency()
)
select date,
       sum(case when type not in ('credit','loan') then coalesce(current,0) else 0 end) as assets,
       sum(case when type in ('credit','loan') then coalesce(current,0) else 0 end) as liabilities,
       sum(fin.signed_balance(type, current)) as net_worth
from filled group by date;
comment on view agent.net_worth_daily is 'Daily net worth in the base currency, from balance snapshots (history starts when accounts were connected).';

create or replace view agent.holdings as
with latest as (select account_id, max(date) as date from fin.holding_snapshots group by account_id)
select h.date as as_of, h.account_id, a.name as account, c.institution_name as institution,
       s.ticker, s.name as security, s.type as security_type,
       h.quantity, h.price, h.value, h.cost_basis,
       h.value - h.cost_basis as unrealized_gain, h.currency
from fin.holding_snapshots h
join latest l on l.account_id = h.account_id and l.date = h.date
join fin.securities s on s.id = h.security_id
join fin.accounts a on a.id = h.account_id join fin.connections c on c.id = a.connection_id
where not a.hidden;
comment on view agent.holdings is 'Latest investment positions per account.';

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
select t.id, t.date, t.type, t.subtype, t.description, s.ticker, s.name as security,
       t.quantity, t.price, t.amount, t.fees, t.currency, t.account_id, a.name as account
from fin.investment_transactions t join fin.accounts a on a.id = t.account_id
left join fin.securities s on s.id = t.security_id;
comment on view agent.investment_transactions is 'amount < 0 = cash out of the account (e.g. a buy).';

create or replace view agent.recurring as
select r.id, r.direction, coalesce(r.merchant, r.description) as merchant, r.description,
       r.category, r.frequency, r.average_amount, r.last_amount, r.first_date, r.last_date,
       r.predicted_next_date, r.is_active, r.status, r.account_id, a.name as account
from fin.recurring_streams r left join fin.accounts a on a.id = r.account_id;
comment on view agent.recurring is 'Detected subscriptions, bills and income. average_amount < 0 = outflow.';
