-- Sandbox LOGIN role for the query_sql MCP tool: SELECT on agent.* views only.
-- It must be a separate login (not SET ROLE from the owner connection), otherwise
-- set_config('role', ...) could switch back to the session user.
-- Its password is derived from TOKEN_ENC_KEY and set by scripts/migrate.mjs.
do $$ begin
  if not exists (select from pg_roles where rolname = 'agent_reader') then create role agent_reader login; end if;
end $$;
alter role agent_reader login;
grant usage on schema agent to agent_reader;
grant select on all tables in schema agent to agent_reader;
alter default privileges in schema agent grant select on tables to agent_reader;
alter role agent_reader set default_transaction_read_only = on;
alter role agent_reader set statement_timeout = '5s';
alter role agent_reader set search_path = agent;
