-- Owner-entered data (docs/extensibility.md sections 4 and 12): small named values SQL can read.
-- Migration 0007 is reserved for C1; the gap is intentional (migrations apply in name order).
--   fin_data   core table, NOT queryable through query_sql (fin_ prefix). Written only through lib/data.ts.
--   agent_data agent-visible view; `number` is `value` as a number when it is numeric text, else null.
--              Documented as NOT FOR SECRETS: anything here is readable by agents.
-- namespace: lowercase id (a pack id, or x_<plugin id>); key: any text up to 128 chars; value: at most 4096 bytes.
create table if not exists fin_data (
  namespace text not null check (namespace glob '[a-z]*' and namespace not glob '*[^a-z0-9_]*' and length(namespace) <= 48),
  key text not null check (length(key) between 1 and 128),
  value text not null check (length(cast(value as blob)) <= 4096),
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  primary key (namespace, key)
) without rowid;

-- number: only plain JSON numbers qualify ('12', '-3.5', '1e3'); '', 'abc', '12abc', '0x10', 'NaN' give null.
-- The CASE guards json_type from ever seeing text that is not valid JSON.
create view agent_data as
select namespace, key, value,
       case when json_valid(value) and json_type(value) in ('integer', 'real') then cast(value as real) else null end as number,
       updated_at
from fin_data;
