-- Scope the seeded spending queries to non-hidden, base-currency accounts and base-currency (or null) transactions,
-- matching lib/queries.ts. Only rewrites rows whose SQL still equals the original 0003 seed text so owner edits are kept.

update fin_saved_queries
set sql = 'select t.category, round(sum(-t.amount), 2) as spent, count(*) as transactions
from agent_transactions t
join agent_accounts a on a.account_id = t.account_id
where t.amount < 0 and not t.is_transfer
  and not a.hidden and a.in_base_currency
  and (t.currency is null or t.currency = (select base_currency from agent_meta))
  and t.date >= date($1, ''start of month'')
  and t.date < date($1, ''start of month'', ''+1 month'')
group by t.category
order by spent desc',
    description = case
      when description = 'Spending per category for one calendar month (transfers excluded), largest first. Amounts are positive magnitudes of money out.'
      then 'Spending per category for one calendar month (transfers, hidden accounts and other currencies left out), largest first. Amounts are positive magnitudes of money out.'
      else description
    end
where slug = 'monthly_category_spend'
  and sql = 'select category, round(sum(-amount), 2) as spent, count(*) as transactions
from agent_transactions
where amount < 0 and not is_transfer
  and date >= date($1, ''start of month'')
  and date < date($1, ''start of month'', ''+1 month'')
group by category
order by spent desc';

update fin_saved_queries
set sql = 'select t.merchant, round(sum(-t.amount), 2) as total_spent, count(*) as transactions, max(t.date) as last_date
from agent_transactions t
join agent_accounts a on a.account_id = t.account_id
where t.amount < 0 and not t.is_transfer
  and not a.hidden and a.in_base_currency
  and (t.currency is null or t.currency = (select base_currency from agent_meta))
  and t.date >= $1
group by t.merchant
order by total_spent desc
limit 15',
    description = case
      when description = 'Merchants you have spent the most with since a given date (transfers excluded), largest first.'
      then 'Merchants you have spent the most with since a given date (transfers, hidden accounts and other currencies left out), largest first.'
      else description
    end
where slug = 'largest_merchants'
  and sql = 'select merchant, round(sum(-amount), 2) as total_spent, count(*) as transactions, max(date) as last_date
from agent_transactions
where amount < 0 and not is_transfer and date >= $1
group by merchant
order by total_spent desc
limit 15';
