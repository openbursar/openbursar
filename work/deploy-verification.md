# First real deploy + verification

**Status:** blocked — waiting on: repo transfer to `openbursar` org, merge to `main`, Deploy button run.

## Don
- [ ] Transfer repo to `openbursar` org
- [ ] Merge integration branch to `main`
- [ ] Deploy via README button (Supabase integration, `OWNER_EMAILS`)
- [ ] Create Plaid account, paste Sandbox keys on /setup

## Verify (main session, once deployed)
- [ ] `agent_reader.<ref>` login through Supavisor (query_sql)
- [ ] claude.ai custom connector ↔ Supabase OAuth 2.1 (discovery, consent, JWT `sub`/`client_id`)
- [ ] Settings: listGrants / revokeGrant fields
- [ ] Plaid Sandbox: Link, test bank button, webhook signature verification
- [ ] Integration env var names (SUPABASE_SECRET_KEY vs SERVICE_ROLE_KEY)
- [ ] Daily cron runs and writes snapshots
