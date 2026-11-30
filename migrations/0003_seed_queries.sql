-- Default saved queries (port of the seed rows in supabase/migrations/0004). SQLite dialect: bind parameters are
-- $1, $2, ... (rewritten to ?1, ?2 by lib/sql-sandbox.ts); dates are TEXT so date() functions do the month math.
insert into fin_saved_queries (slug, title, description, sql, params, expose_as_tool, show_on_dashboard) values
('monthly_category_spend', 'Spending by category (month)',
 'Spending per category for one calendar month (transfers excluded), largest first. Amounts are positive magnitudes of money out.',
 'select category, round(sum(-amount), 2) as spent, count(*) as transactions
from agent_transactions
where amount < 0 and not is_transfer
  and date >= date($1, ''start of month'')
  and date < date($1, ''start of month'', ''+1 month'')
group by category
order by spent desc',
 '[{"name":"month","type":"date","required":false,"default":"month_start","description":"Any date inside the month, YYYY-MM-DD (default: this month)"}]',
 1, 0),
('largest_merchants', 'Largest merchants',
 'Merchants you have spent the most with since a given date (transfers excluded), largest first.',
 'select merchant, round(sum(-amount), 2) as total_spent, count(*) as transactions, max(date) as last_date
from agent_transactions
where amount < 0 and not is_transfer and date >= $1
group by merchant
order by total_spent desc
limit 15',
 '[{"name":"since","type":"date","required":false,"default":"today-90d","description":"Start date, YYYY-MM-DD (default: 90 days ago)"}]',
 1, 1)
on conflict (slug) do nothing;
