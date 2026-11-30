alter table fin.items add column if not exists sync_lock_until timestamptz;
