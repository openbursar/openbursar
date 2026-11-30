# First real deploy + verification

**Status:** projects created; waiting on Vercel GitHub app access + Supabase↔Vercel link.

- Repo: `openbursar/openbursar` — `main` and `release` at the v0.1 + workstreams state (Nov 30)
- Supabase: project `openbursar` (ref `hmrtfolmbfhopudutpvd`, us-east-1, Don's Org)
- Vercel: project `openbursar` (`prj_Qas8LKKoD6mfmcQMc32ZlMQdrZSt`, team Don's projects). Node 22. Vercel Auth on previews only
  (production must be public for claude.ai, Plaid webhooks and cron). Env set: OWNER_EMAILS, CRON_SECRET.
  Git link pending (Vercel GitHub app needs access to the openbursar org); production branch should be `release`.

## Don
- [x] Transfer repo to `openbursar` org
- [x] Push to `main` + create `release`
- [ ] Give the Vercel GitHub app access to the `openbursar` org
- [ ] Supabase → Project Settings → Integrations → Vercel: link `openbursar` ↔ `openbursar`
- [ ] Create Plaid account, paste Sandbox keys on /setup

## Verify (main session, once deployed)
- [ ] `agent_reader.<ref>` login through Supavisor (query_sql)
- [ ] claude.ai custom connector ↔ Supabase OAuth 2.1 (discovery, consent, JWT `sub`/`client_id`)
- [ ] Settings: listGrants / revokeGrant fields
- [ ] Plaid Sandbox: Link, test bank button, webhook signature verification
- [ ] Integration env var names (SUPABASE_SECRET_KEY vs SERVICE_ROLE_KEY)
- [ ] Daily cron runs and writes snapshots
