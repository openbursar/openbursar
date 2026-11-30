-- Extension tier 1: categorization rules and saved queries (no code, stored in the database).

-- ---------------------------------------------------------------------------------------------
-- Categorization rules
-- ---------------------------------------------------------------------------------------------
-- match:  JSON object, all present keys must hold (AND). Keys:
--           merchant_contains     text, case-insensitive substring of merchant (or description if no merchant)
--           description_contains  text, case-insensitive substring of the raw description
--           amount_min / amount_max  numbers, compared with the SIGNED amount (money out is negative)
--           account_id            uuid of fin.accounts
--           provider_category     the provider's primary category key (e.g. FOOD_AND_DRINK)
--         An empty match matches nothing (never "everything").
-- action: JSON object. Keys: category (canonical key from lib/categories.ts), is_transfer (boolean).
-- Precedence: lower priority number wins; ties by created_at. Each action key is resolved independently
-- (the first matching rule that sets "category" supplies the category, the first that sets "is_transfer"
-- supplies is_transfer).
create table fin.rules (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  enabled boolean not null default true,
  priority int not null default 100,
  match jsonb not null default '{}',
  action jsonb not null default '{}',
  created_at timestamptz not null default now(),
  check (jsonb_typeof(match) = 'object'),
  check (jsonb_typeof(action) = 'object')
);
alter table fin.rules enable row level security;

-- Rule-driven transfer flag. The provider's own is_transfer is overwritten by every sync, so rules write
-- to this separate column. NULL = no rule applies (the provider's value stands); true/false = a rule
-- decided. agent.transactions exposes coalesce(is_transfer_rule, is_transfer), so a rule can both mark
-- and un-mark transfers, and disabling the rule restores the provider's value.
alter table fin.transactions add column is_transfer_rule boolean;

create or replace view agent.transactions as
select t.id, t.date, t.authorized_date, t.amount, t.currency,
       coalesce(t.merchant, t.description) as merchant, t.description, t.logo_url,
       coalesce(t.category_user, t.category_rule, t.category_provider, 'UNCATEGORIZED') as category,
       t.category_detailed, coalesce(t.is_transfer_rule, t.is_transfer) as is_transfer, t.pending, t.payment_channel, t.note,
       t.account_id, a.name as account, a.mask as account_mask, c.institution_name as institution
from fin.transactions t join fin.accounts a on a.id = t.account_id join fin.connections c on c.id = t.connection_id;

create or replace function fin.rule_matches(m jsonb, t fin.transactions) returns boolean
language sql stable as $$
  select (m ?| array['merchant_contains','description_contains','amount_min','amount_max','account_id','provider_category'])
    and (not m ? 'merchant_contains'    or strpos(lower(coalesce(t.merchant, t.description, '')), lower(m->>'merchant_contains')) > 0)
    and (not m ? 'description_contains' or strpos(lower(coalesce(t.description, '')), lower(m->>'description_contains')) > 0)
    and (not m ? 'amount_min'           or t.amount >= (m->>'amount_min')::numeric)
    and (not m ? 'amount_max'           or t.amount <= (m->>'amount_max')::numeric)
    and (not m ? 'account_id'           or t.account_id::text = lower(m->>'account_id'))
    and (not m ? 'provider_category'    or upper(coalesce(t.category_provider, '')) = upper(m->>'provider_category'))
$$;

-- Recompute category_rule / is_transfer_rule for the given transactions (all when ids is null) in one
-- set-based statement. Never touches category_user. Returns the number of rows changed.
create or replace function fin.apply_rules(ids uuid[] default null) returns integer
language sql as $$
  with calc as (
    select t.id,
      (select r.action->>'category' from fin.rules r
        where r.enabled and nullif(r.action->>'category', '') is not null and fin.rule_matches(r.match, t)
        order by r.priority, r.created_at, r.id limit 1) as cat,
      (select (r.action->>'is_transfer')::boolean from fin.rules r
        where r.enabled and jsonb_typeof(r.action->'is_transfer') = 'boolean' and fin.rule_matches(r.match, t)
        order by r.priority, r.created_at, r.id limit 1) as xfer
    from fin.transactions t
    where ids is null or t.id = any(ids)
  ), upd as (
    update fin.transactions t set category_rule = c.cat, is_transfer_rule = c.xfer
    from calc c
    where c.id = t.id and (t.category_rule is distinct from c.cat or t.is_transfer_rule is distinct from c.xfer)
    returning 1
  )
  select count(*)::int from upd
$$;

-- ---------------------------------------------------------------------------------------------
-- Saved queries
-- ---------------------------------------------------------------------------------------------
-- A named, parameterized, read-only SELECT over the agent.* views. It only ever runs through the
-- agent_reader sandbox. Parameters are referenced as $1, $2, ... in the order of the params array and are
-- always sent as real bind parameters (never spliced into the SQL).
-- params: [{ "name": "since", "type": "text|number|date", "required": false, "default": "today-90d",
--            "description": "..." }]   (date defaults may be an ISO date, "today", "today-<N>d", "month_start", "year_start")
create table fin.saved_queries (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9_]+$' and length(slug) <= 48),
  title text not null,
  description text not null default '',
  sql text not null,
  params jsonb not null default '[]' check (jsonb_typeof(params) = 'array'),
  expose_as_tool boolean not null default false,
  show_on_dashboard boolean not null default false,
  created_at timestamptz not null default now()
);
alter table fin.saved_queries enable row level security;

insert into fin.saved_queries (slug, title, description, sql, params, expose_as_tool, show_on_dashboard) values
('monthly_category_spend', 'Spending by category (month)',
 'Spending per category for one calendar month (transfers excluded), largest first. Amounts are positive magnitudes of money out.',
 $q$select category, round(sum(-amount), 2) as spent, count(*) as transactions
from transactions
where amount < 0 and not is_transfer
  and date >= date_trunc('month', $1::date)::date
  and date < (date_trunc('month', $1::date) + interval '1 month')::date
group by category
order by spent desc$q$,
 '[{"name":"month","type":"date","required":false,"default":"month_start","description":"Any date inside the month, YYYY-MM-DD (default: this month)"}]',
 true, false),
('largest_merchants', 'Largest merchants',
 'Merchants you have spent the most with since a given date (transfers excluded), largest first.',
 $q$select merchant, round(sum(-amount), 2) as total_spent, count(*) as transactions, max(date) as last_date
from transactions
where amount < 0 and not is_transfer and date >= $1::date
group by merchant
order by total_spent desc
limit 15$q$,
 '[{"name":"since","type":"date","required":false,"default":"today-90d","description":"Start date, YYYY-MM-DD (default: 90 days ago)"}]',
 true, true)
on conflict (slug) do nothing;
