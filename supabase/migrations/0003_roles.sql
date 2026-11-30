-- Login roles used by the app through Supavisor (user "<role>.<project_ref>").
-- Passwords are set out-of-band:  alter role app_rw password '...';  alter role app_ro password '...';
do $$ begin
  if not exists (select from pg_roles where rolname = 'app_rw') then create role app_rw login; end if;
  if not exists (select from pg_roles where rolname = 'app_ro') then create role app_ro login; end if;
end $$;

-- app_rw: full access to fin + agent.
grant usage on schema fin, agent to app_rw;
grant all on all tables in schema fin to app_rw;
grant all on all sequences in schema fin to app_rw;
grant select on all tables in schema agent to app_rw;
grant execute on all functions in schema fin to app_rw;
do $$ declare t record; begin
  for t in select tablename from pg_tables where schemaname = 'fin' loop
    execute format('drop policy if exists app_rw_all on fin.%I', t.tablename);
    execute format('create policy app_rw_all on fin.%I to app_rw using (true) with check (true)', t.tablename);
  end loop;
end $$;

-- app_ro: SELECT on agent views only (views run with owner rights), read-only, 5s timeout.
grant usage on schema agent to app_ro;
grant select on all tables in schema agent to app_ro;
alter role app_ro set default_transaction_read_only = on;
alter role app_ro set statement_timeout = '5s';
alter role app_rw set statement_timeout = '60s';
