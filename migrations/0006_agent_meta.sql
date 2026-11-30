-- agent_meta: one row describing the agent_* contract (docs/extensibility.md section 9, versioning).
--   schema_version  integer; bumped only with a breaking change to any agent_* view (a new contract version).
--                   Within a version, changes are additive only (tests/db/contract.test.ts vs docs/contracts/agent-v1.json).
--   app_version     the application release that created this view (a view cannot see package.json); informational.
--   base_currency / timezone  household settings, same defaults the app uses (lib/settings.ts).
-- lib/sql-sandbox.ts AGENT_VIEWS must list this view (CI test).
create view agent_meta as
select 1 as schema_version,
       '0.1.0' as app_version,
       coalesce((select json_extract(value, '$') from fin_settings where key = 'base_currency'), 'USD') as base_currency,
       coalesce((select json_extract(value, '$') from fin_settings where key = 'timezone'), 'UTC') as timezone;
