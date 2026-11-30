-- Key/value store for runtimes without a KV service (Node/Docker, Vercel + Turso): lib/runtime/sql-kv.ts.
-- On Cloudflare the OAUTH_KV namespace is used instead and this table stays empty.
-- expires_at is unix seconds (Workers KV semantics); reads ignore expired rows.
create table if not exists fin_kv (
  key text primary key,
  value text not null,
  metadata text,
  expires_at integer
);
create index if not exists fin_kv_expires on fin_kv (expires_at) where expires_at is not null;
