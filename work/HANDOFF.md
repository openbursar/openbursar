# Handoff — OpenBursar (2026-11-30)

Start here. Then read `docs/extensibility.md` (the plan), `work/cloudflare.md` (architecture), `work/extensibility-progress.md` (status).

## Where things are
- **Repo:** `github.com/openbursar/openbursar` (public, MIT). **`main` is the Cloudflare version** and the default
  branch; work goes in PRs into `main` (protected, CI `test` must pass). As of 2026-12-01 `main`, `cloudflare` and
  `release` all point at the same commit. The old Vercel + Supabase version is archived at tag
  `archive/release-vercel-20261130`. Plan: point the live deploy at `release` and cut releases from `main`.
- **Live personal deployment:** https://openbursar.zhaodongz2013062-5fc.workers.dev — Cloudflare Workers Builds,
  connected to `openbursar/openbursar`, branch `cloudflare`, build `npm run build`, deploy `npm run deploy`
  (= `wrangler deploy && wrangler d1 migrations apply DB --remote`), NODE_VERSION 22, previews off.
  **Every push to `cloudflare` deploys to the owner's live site.** Bindings: D1 `openbursar`
  (06cf8dbb-7030-44e2-9e34-18969be60229), KV for OAuth, daily cron 11:17 UTC. Secret: `OWNER_PASSPHRASE` (owner has it).
  Owner has claimed it with a passkey, connected banks via Plaid Production (Trial plan: 10 lifetime Items), and connected
  claude.ai to `/api/mcp`.
- Spike resources (`openbursar-spike` worker, D1, KV) were deleted on 2026-11-30.

## Stack
Hono + `hono/jsx` server rendering with small `hono/jsx/dom` islands (no Next.js; Worker bundle ~466 KiB gzip of 3 MiB
free limit). D1/SQLite; runtime adapters in `lib/runtime/` (D1, `node:sqlite`, KV-over-SQL, migrator). Auth: passkeys
(owner) + `@cloudflare/workers-oauth-provider` (MCP OAuth 2.1, DCR) + optional static `MCP_TOKEN`. Providers: Plaid
(default), SimpleFIN, SnapTrade, CSV, demo, plugin providers. Targets: Cloudflare Worker (`src/worker.ts`), Node/Docker
(`src/node.ts` → `dist/server.mjs`; `mcp` and `backup` subcommands), Docker image + compose (CI-verified in
`.github/workflows/docker.yml`, amd64 + arm64).

## Commands
`npm run typecheck` · `npm test` (D1/Miniflare) · `npm run test:node` (node:sqlite) · `npm run test:server` (built Node
server) · `npm run build` · `npx wrangler deploy --dry-run` (prints bundle size) · `npm run perf:d1` (rows-read cost)
· `npm run gen:plugins`. Current: 464 / 160 / 25 tests pass, 1 known todo (spending totals vs other currencies/hidden
accounts — design decision pending).

## Extensibility plan status (docs/extensibility.md §12, order in §12.9)
Done: A1a, A1b, A1c, A2, A3, S1, B1, C4a, L1, F1a, F1b, F1c, Z1 (RentCast plugin in `examples/plugins/rentcast/`).
Next, in order: **P1** (plugin sources outside the repo: gitignored `plugins.local.json` + `OB_PLUGIN_SOURCES` build
var + pinned GitHub refs) → **K1** custom categories (owner said yes) → C1 packs lib → C2 pack UI → C3 views → C4b pack
inputs, C5 CSV download → E1/E2 ingest → F2 plugin dir (Docker), U1 update workflow → D0–D4 events/webhooks/alerts →
F3 plugin event handlers → G1 annotate scope (owner said: plain revocable tokens OK).

## How the work was run (worked well)
Until 2026-11-30: one milestone = one branch `ext/<id>` off `cloudflare`, in its own git worktree, implemented by one
agent with the milestone text from §12 as the spec; §12.1 rules are binding (owned files, pre-assigned migration
numbers, every done-condition an automated test, never weaken tests). Lead verified all five commands, merged into
`cloudflare`, pushed (→ deploys), updated `work/extensibility-progress.md`. **Now:** branch off `origin/main`, open a
PR into `main`; only Don approves pushes to `cloudflare` or `release` (they deploy). Parallel milestones touching the same file merged cleanly when
they stuck to their Owns/Touches lists.

## Owner decisions on record
Cloudflare-first, Plaid default; passkeys (no Google OAuth); keep the Plaid SDK; Hono over Next; Docker + local MCP
(stdio and localhost token); plugins vendored or from separate repos via P1, no npm-dependency plugins; custom
categories yes; plain tokens for headless categorizers yes; RentCast (not Zillow scraping) for home values; MIT.
Owner wants `openbursar.dev` (not yet bought); passkeys are bound to the hostname, so moving the site needs a
`RESET_OWNER` re-claim.

## Open items / gotchas
- **To install RentCast on the owner's site**, use P1 (separate repo + `OB_PLUGIN_SOURCES` build variable) rather than
  committing `plugins/rentcast` to `main`, which is also upstream. The owner pastes the RentCast key in the app
  (Settings → Data sources), never in chat. Free tier: 50 requests/month; 429 handling is assumed (not in RentCast docs).
- Plaid OAuth-bank return page (`/plaid/oauth-return`) is live; redirect URI must be registered in the Plaid dashboard.
- The README's Deploy button points at `openbursar/openbursar`'s default branch, which is now `main` (the Cloudflare
  version), so it deploys the current code.
- **Docker image not published:** `docker.yml` tags `:release` only on `v*` tag pushes and no `v*` tag exists; the
  GHCR package also appears to refuse anonymous pulls. `docs/docker.md` carries a build-from-source note until Don
  publishes a tag and makes the package public.
- D1 free tier: 5M rows read/day account-wide. App estimated ~0.9M/day per owner after migration 0004; full-history net
  worth / portfolio series are the most expensive (a stored daily net-worth table would fix it).
- `@cloudflare/workers-oauth-provider` imports `cloudflare:workers`; Node build aliases it to
  `lib/runtime/cf-workers-stub.ts`.
- `node:sqlite` cannot interrupt a query; `query_sql` on Node runs in a killable child process (5 s).
