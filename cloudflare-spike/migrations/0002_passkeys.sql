-- Owner passkeys (WebAuthn). The owner is the single row in fin_members; credentials reference it.
create table fin_passkeys (
  credential_id text primary key,             -- base64url
  user_id text not null references fin_members(user_id) on delete cascade,
  public_key text not null,                   -- base64url COSE key
  counter integer not null default 0,
  transports text,                            -- JSON array
  device_type text,                           -- singleDevice | multiDevice
  backed_up integer not null default 0,
  label text,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_used_at text
);
