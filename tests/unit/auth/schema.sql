-- The auth tables of migrations/0001_schema.sql (data layer), reduced to what the auth tests need.
create table fin_settings (key text primary key, value text, secret_enc text, updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
create table fin_owner (user_id text primary key, created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
create table fin_passkeys (
  credential_id text primary key,
  user_id text not null references fin_owner(user_id) on delete cascade,
  public_key text not null, counter integer not null default 0, transports text, device_type text, backed_up integer not null default 0,
  label text, created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')), last_used_at text
);
