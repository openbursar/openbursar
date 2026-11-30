# Morning checklist (personal deployment)

Site: https://openbursar.zhaodongz2013062-5fc.workers.dev — deploys automatically from branch `cloudflare` via Workers Builds.

> **Blocker until 00:00 UTC (or until you upgrade):** the site shows "The database isn't ready". The account hit D1's free-tier limit of 5M rows read per day (account-wide). The `openbursar-spike` benchmark database used 32M reads at 10:00 UTC; your real database used 51. Fix: upgrade to **Workers Paid ($5/mo)**, which lifts the cap right away (25B reads/month included), or wait for the midnight-UTC reset. Nothing is lost: the Worker deployed fine, and migrations were already applied.
> Fixed in code: the real app's own queries were also heavy (est. ~84M rows/day for one owner, mostly portfolio history). Indexes and view rewrites (migration 0004) bring that to ~0.9M/day. Measure with `npm run perf:d1`.
> **After upgrading or after the reset:** Cloudflare dashboard → Workers → openbursar → Deployments/Builds → **Retry** the latest build so migration 0004 applies. Until then, the app works on the old, slower views.

## What's live
- Passkey owner login (claim page at `/login`), Setup checklist, dashboard, MCP at `/api/mcp` with OAuth (DCR + PKCE).
- D1 schema migrated; daily sync cron at 11:17 UTC.
- Plaid is the default source, including the OAuth return page (`/plaid/oauth-return`) that Chase/BofA-style banks need.

## Your steps (≈15 min)
1. **Claim the site.** Open the URL → enter the setup code (your `OWNER_PASSPHRASE`) → register a passkey. The production page uses `@simplewebauthn/browser`, so this is the first real-device test of it; if it fails, tell me the error text.
2. **Plaid redirect URI.** Plaid dashboard → Developers → API → Allowed redirect URIs → add
   `https://openbursar.zhaodongz2013062-5fc.workers.dev/plaid/oauth-return`
3. **Plaid keys.** Setup page → paste Client ID + **Production** secret, environment Production. (Keys are encrypted in D1; no redeploy.)
4. **Connect a bank.** Trial plan = 10 lifetime connections, so don't burn slots on retries: if a connection fails, use **Reconnect** on that connection (Plaid update mode, no new slot) rather than adding it again.
5. **Connect Claude.** claude.ai → Settings → Connectors → Add custom connector → `https://openbursar.zhaodongz2013062-5fc.workers.dev/api/mcp` → sign in with your passkey → Approve.
6. Optional: Workers Paid ($5/mo) — bundle is 3,031 KiB gzip vs the 3,072 KiB Free limit, so the next feature could tip it over.

**Lost your passkey?** Set a new value for the `RESET_OWNER` secret in the Worker settings and reload: that clears the owner and passkeys (your data stays), then re-claim with the setup code. Rotating `OWNER_PASSPHRASE` does not reset passkeys — it only signs you out and makes stored Plaid keys unreadable.

## Not done / known gaps
- MCP integration tests need rebuilding on D1 (unit + auth suites pass: 310/310, 1 todo).
- Spending totals don't yet exclude hidden accounts / other currencies (design decision pending).
- Spike resources (`openbursar-spike` worker, D1, KV) still exist; safe to delete.
- Later: point Workers Builds' production branch at `release` once `cloudflare` is merged.
