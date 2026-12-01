-- K1: owner-defined categories and per-transaction review state (docs/extensibility.md 12.9).
-- The number gap (0007, 0009, 0010) is intentional: those numbers belong to other milestones; migrations apply in name order.
--   fin_categories    core table, NOT queryable through query_sql (fin_ prefix). Written only through lib/categories.ts.
--                     kind groups the order: spend, then income, then transfer (position). slot is the chart colour
--                     slot (0 = "other"; null = hollow ring, used by income/transfer). builtin = 1 for the 17 seeded keys.
--   agent_categories  agent-visible view: key, label, kind, builtin (no slot/position: presentation only).
--   reviewed_at       NULL = not reviewed yet. Backfilled for existing rows; sync never writes it.

create table fin_categories (
  key text primary key check (key glob '[A-Z]*' and key not glob '*[^A-Z0-9_]*' and length(key) <= 40),
  label text not null check (length(label) between 1 and 40),
  kind text not null check (kind in ('spend', 'income', 'transfer')),
  slot integer check (slot is null or slot between 0 and 8),
  position integer not null,
  builtin integer not null default 0,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
create unique index fin_categories_label on fin_categories (lower(label));

insert into fin_categories (key, label, kind, slot, position, builtin) values
  ('FOOD_AND_DRINK', 'Food & drink', 'spend', 1, 1, 1),
  ('GENERAL_MERCHANDISE', 'Shopping', 'spend', 2, 2, 1),
  ('RENT_AND_UTILITIES', 'Rent & utilities', 'spend', 3, 3, 1),
  ('TRANSPORTATION', 'Transportation', 'spend', 4, 4, 1),
  ('ENTERTAINMENT', 'Entertainment', 'spend', 5, 5, 1),
  ('TRAVEL', 'Travel', 'spend', 6, 6, 1),
  ('MEDICAL', 'Medical', 'spend', 7, 7, 1),
  ('LOAN_PAYMENTS', 'Loan payments', 'spend', 8, 8, 1),
  ('PERSONAL_CARE', 'Personal care', 'spend', 0, 9, 1),
  ('GENERAL_SERVICES', 'Services', 'spend', 0, 10, 1),
  ('HOME_IMPROVEMENT', 'Home improvement', 'spend', 0, 11, 1),
  ('GOVERNMENT_AND_NON_PROFIT', 'Government & non-profit', 'spend', 0, 12, 1),
  ('BANK_FEES', 'Bank fees', 'spend', 0, 13, 1),
  ('UNCATEGORIZED', 'Uncategorized', 'spend', 0, 14, 1),
  ('INCOME', 'Income', 'income', null, 15, 1),
  ('TRANSFER_IN', 'Transfer in', 'transfer', null, 16, 1),
  ('TRANSFER_OUT', 'Transfer out', 'transfer', null, 17, 1);

create view agent_categories as
select key, label, kind, builtin from fin_categories;

alter table fin_transactions add column reviewed_at text;
-- An upgrade must not show the whole history as "to review": every existing row counts as reviewed now.
update fin_transactions set reviewed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now');
-- Makes the unreviewed count and the review queue cheap; the partial index stays tiny once the backlog is cleared.
create index fin_transactions_unreviewed on fin_transactions (date desc) where reviewed_at is null;
