-- The tables the auth layer needs (mirrors "Requests to foundation" in work/cloudflare.md; when the foundation's
-- migrations carry them, tests apply those instead).
create table fin_members (user_id text primary key, email text unique, created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
create table fin_passkeys (
  credential_id text primary key,
  user_id text not null references fin_members(user_id) on delete cascade,
  public_key text not null, counter integer not null default 0, transports text, device_type text, backed_up integer not null default 0,
  label text, created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')), last_used_at text
);
create table fin_auth_state (key text primary key, value text not null, updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
