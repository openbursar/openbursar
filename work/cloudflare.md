# Cloudflare port

**Decision (Nov 30):** move from Vercel + Supabase to Cloudflare-only (one account: Workers + D1 + Cron + OAuth provider).
The Vercel + Supabase deploy stays live (openbursar-app.vercel.app) until the Cloudflare version replaces it.
Owner login (Nov 30): **passkeys built into the app** (first-run claim with a one-time setup code; recovery via redeploy/secret rotation). Cloudflare Access = optional hardening. No Google/GitHub OAuth apps.
Provider default: **Plaid** (one provider for banks + investments); SimpleFIN / SnapTrade kept as optional no-approval providers.

## Phase 1 — spike (subagent, branch `work/cf-spike`)
Prove on the real account (token saved for api.cloudflare.com):
1. Next.js 16 dashboard on Workers via @opennextjs/cloudflare (or decide on an alternative)
2. D1 schema + views port; **read-only sandbox for query_sql** (D1 has no roles) — options and a recommendation
3. MCP OAuth via `workers-oauth-provider`; owner login (GitHub OAuth vs Cloudflare Access vs other) — recommendation
4. Plaid SDK / fetch providers on the Workers runtime; cron triggers alongside OpenNext
5. Encryption master secret without SUPABASE_SECRET_KEY (worker secret? generated at deploy?)
Deliverable: a deployed `openbursar-spike` worker with demo data + a few MCP tools, and a written recommendation.

## Phase 2 — port (after the spike)
- [ ] TBD from spike findings
