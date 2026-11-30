> **Note:** the deployment target is now Cloudflare (Workers + D1 + KV), not Vercel + Supabase. This document is the original design record; see [work/cloudflare.md](work/cloudflare.md) for the current architecture.

# OpenBursar — self-hosted finance dashboard + MCP server (design)

An open-source template anyone can deploy to **their own** Vercel + Supabase + Plaid accounts. Each person ends up with:

1. a private **dashboard website**: net worth, transactions, spending, holdings, and connected accounts
2. a **remote MCP server** that Claude (claude.ai connectors, Claude Code, the API) and other agents can use, with OAuth

Every deployment serves one household and uses that household's own Plaid keys. There is no central service and no shared data. This keeps you on the right side of Plaid's terms and means the maintainers never hold anyone's financial data.

## Prior art (Nov 2026)

| project | stack | remote / claude.ai | holdings | history | dashboard | notes |
|---|---|---|---|---|---|---|
| [piotr-k/plaid-finance-mcp](https://github.com/piotr-k/plaid-finance-mcp) | TS, SQLite, Fly | yes (OAuth) | no | no | no | closest in spirit; MIT |
| [t-rhex/plaid-mcp](https://github.com/t-rhex/plaid-mcp) | Python, SQLite, Fly/Docker | bearer only | yes | no | TUI | broad tool set; MIT |
| [Studio-Saelix/finance-mcp](https://github.com/Studio-Saelix/finance-mcp) | Python, SQLite | stdio only | yes | no | no | good tool naming; MIT |
| [zsrobinson/money](https://github.com/zsrobinson/money) | Python, SQLite | behind JWT gateway | yes | yes | private web | nice "overview first" tool design |
| [aaymeloglu/bank-mcp](https://github.com/aaymeloglu/bank-mcp) | TS | stdio only | partial | no | no | multi-provider (Plaid, Enable Banking, Tink) |
| Plaid's official MCP | — | — | — | — | — | developer tooling only, no consumer data |

**The gap:** every project above is a small, single-user, SQLite or stdio tool, and most have 0–1 stars. None offers a one-click deploy on serverless infrastructure, a real database with history, an OAuth connector that works in claude.ai, and a dashboard all together. That combination is what this project would be.

Ideas worth borrowing: an `overview` tool that agents call first (zsrobinson), read-only by construction with no payment or transfer tools (Studio-Saelix), and multi-provider adapters later (bank-mcp).

## User experience

1. Click **Deploy to Vercel** in the README. Vercel clones the repo and installs the **Supabase Marketplace integration**, which creates a Supabase project and fills in `POSTGRES_URL`, `SUPABASE_URL`, the keys, and so on. Vercel then asks for four values: `PLAID_CLIENT_ID`, `PLAID_SECRET`, `PLAID_ENV`, and `OWNER_EMAILS`.
2. The first build runs the database migrations automatically.
3. Open the site and sign in by email magic link, restricted to `OWNER_EMAILS`. A **setup checklist** shows what's done and what's missing, e.g. "enable the OAuth server in Supabase" (one toggle) or "connect your first account".
4. **Connect accounts**: click the button, log into your bank in Plaid Link, and the first sync runs automatically.
5. **Connect Claude**: the settings page shows the MCP URL. In claude.ai, open Settings → Connectors → Add custom connector and paste the URL. You approve the consent screen once.

## Architecture

```
                        ┌──────────── Vercel: one Next.js app ─────────────┐
 browser (owner) ─────► │ /            dashboard (Supabase Auth session)   │
                        │ /oauth/consent  approve MCP clients              │
 Claude / agents ─────► │ /api/mcp     MCP, Streamable HTTP, stateless     │──► Supabase
                        │ /.well-known/oauth-protected-resource            │     Postgres  (data, views)
 Plaid ───────────────► │ /api/plaid/webhook   verify JWT → sync           │     Auth      (login + OAuth 2.1 server)
 Vercel Cron ─────────► │ /api/cron/daily      sync + snapshots            │
                        └──────────────────────────────────────────────────┘
```

### Auth: use Supabase for everything, with no custom OAuth code

- **Dashboard login**: Supabase Auth with email OTP or magic link. Users not listed in `OWNER_EMAILS` are rejected, and you can turn signups off after setup.
- **MCP OAuth**: Supabase Auth's **OAuth 2.1 server** (public beta since Nov 2025) supports Dynamic Client Registration and PKCE, so it works with claude.ai connectors as-is. The app contributes only two things:
  - the **consent page** (`/oauth/consent`), which Supabase redirects to with an `authorization_id`. The page checks the owner's session and approves or denies.
  - **`/.well-known/oauth-protected-resource`**, which points `authorization_servers` at `https://<ref>.supabase.co/auth/v1`.
- The **MCP endpoint** verifies the bearer token as a Supabase JWT against the project's JWKS and checks that the user is a member of the household. A valid token alone isn't enough.
- **Fallback**: an optional static `MCP_TOKEN` for Claude Code, scripts and testing.
- **Risk**: the OAuth server is still in beta. If it becomes a problem, keep a small built-in OAuth server (about 200 lines, already drafted in `app/oauth/*`) behind a flag.

Doing it this way also removes the separate admin password, the password-attempt table and the token tables, which means less security-critical code for the community to audit.

### Data and sync (carried over from the first draft, mostly unchanged)

- Schema `fin` holds the tables and is not exposed through the Data API. Schema `agent` holds stable, documented views. Both are listed in `supabase/migrations/`.
- Plaid `/transactions/sync` with a cursor, triggered by webhooks. A daily cron writes **balance and holdings snapshots**, which become the net-worth and portfolio history. Investment transactions and recurring streams are cached as well.
- A per-item lease prevents concurrent syncs from racing on the cursor.
- Plaid access tokens are encrypted with AES-256-GCM using `TOKEN_ENC_KEY`. The Vercel template can generate this key, or the setup page shows a one-time command to create it.
- **Sign convention**: negative = money out, everywhere.
- **Membership**: `fin.members(user_id)`. RLS policies let members read their data, so the dashboard can use supabase-js with the user's session directly, and RLS backs up the server code.
- **Migrations**: a tiny runner (`scripts/migrate.ts`) runs during `vercel build` against `POSTGRES_URL_NON_POOLING`. It applies plain `.sql` files in order and records them in `fin.schema_migrations`. There is no ORM.
- **`query_sql` sandbox**: no second database login. It runs `begin read only; set local role agent_reader; set local statement_timeout = '5s'` on the main connection. `agent_reader` is a `NOLOGIN` role that can only `SELECT` from the `agent.*` views.

### MCP tools

| tool | purpose |
|---|---|
| `overview` | **Call first.** Net worth and change over 30 and 365 days, account list, this month's spending vs typical, upcoming bills, data freshness, connection problems |
| `search_transactions` | Filter by dates, account, category, merchant or text, amount and direction; sort; paginate |
| `spending_summary` | Group by category, merchant, month, week or account; leave out transfers; optional comparison to the previous period |
| `get_net_worth` | Series at daily, weekly or monthly intervals, plus a breakdown into assets and liabilities |
| `get_holdings` | Positions, cost basis, unrealized gain/loss, allocation by security, type or account |
| `get_portfolio_history` | Portfolio value over time, per account or in total |
| `get_investment_activity` | Buys, sells, dividends and fees |
| `find_recurring` | Subscriptions, bills and income streams, with a monthly-equivalent total |
| `refresh` | Force a sync now: Plaid `/transactions/refresh` plus balances and holdings. 5-minute cooldown. The only tool that calls Plaid |
| `query_sql` | Read-only `SELECT` over the `agent.*` views (schema documented in the tool description) |

All tools except `refresh` are annotated `readOnlyHint`. Responses are compact JSON with a row cap and a `truncated` flag.

### Dashboard pages

- **Overview**: net-worth chart, account balances, month-to-date spending vs average, sync status
- **Transactions**: searchable, filterable table
- **Spending**: categories over time, top merchants, recurring charges
- **Investments**: allocation, positions, portfolio value over time
- **Settings**: connect, reconnect or remove accounts (Plaid Link, including update mode), MCP URL and connected clients (with revoke), the setup checklist, and Plaid environment status

The pages use server components that read the same `agent.*` views the MCP tools use. That shared layer is what keeps the dashboard and the agents in agreement.

## Repository layout

```
app/
  (dashboard)/ page.tsx  transactions/  spending/  investments/  settings/
  login/  oauth/consent/
  api/mcp/route.ts  api/plaid/{link-token,exchange,webhook}/route.ts  api/cron/daily/route.ts
  .well-known/oauth-protected-resource/route.ts
lib/
  plaid.ts  sync.ts  crypto.ts  db.ts  auth.ts  queries/*.ts   (shared by dashboard + MCP)
  mcp/server.ts  mcp/tools/*.ts
supabase/migrations/*.sql
scripts/migrate.ts
docs/  setup.md  plaid-production.md  connect-claude.md  security.md
vercel.json  .env.example  LICENSE (MIT)
```

## Configuration

| var | source |
|---|---|
| `POSTGRES_URL`, `POSTGRES_URL_NON_POOLING`, `SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY` | Supabase integration (automatic) |
| `PLAID_CLIENT_ID`, `PLAID_SECRET`, `PLAID_ENV` | user, at deploy time |
| `OWNER_EMAILS` | user, at deploy time |
| `TOKEN_ENC_KEY` | user (the setup page shows a command to generate it) |
| `CRON_SECRET` | Vercel |
| `MCP_TOKEN` | optional |

## Security posture (for the README)

- Read-only. There is no code path that moves money, and the app only requests the Plaid `transactions` and `investments` products.
- One deployment per household, so a bug in one deployment can't expose another person's data.
- Plaid tokens are encrypted at the application layer. Data tables aren't exposed through the Data API, and RLS backs up the server code.
- Plaid webhooks are verified using their JWT and body hash.
- MCP access requires a consent step by an owner, and connected clients can be revoked in Settings.
- No telemetry.

## Roadmap

- **v0.1**: deploy button, migrations, Plaid Link, sync and snapshots, MCP tools, Supabase OAuth, minimal dashboard (overview, transactions, settings)
- **v0.2**: spending and investments pages, recurring charges, CSV import for history from before you connected
- **later**: liabilities (loans and mortgage APR), budgets and alerts, manual and offline accounts, other aggregators (SimpleFIN, Enable Banking for the EU)

## Decisions (Nov 30, 2026)

- **License:** MIT. **Auth:** Supabase Auth's OAuth 2.1 server, with `MCP_TOKEN` as a fallback.
- **Deploy:** the Vercel Deploy button provisions Supabase. The goal is a single deploy field, `OWNER_EMAILS`.
- **Encryption key:** derived from a secret Supabase injects, so there is no `TOKEN_ENC_KEY` to generate or back up. Rotating that Supabase key means reconnecting your accounts.
- **Provider keys** (Plaid, later SimpleFIN) are entered in the app and stored encrypted in the database. Env vars override them.
- **Providers:** add a provider interface now (Plaid + Demo). SimpleFIN becomes a first-class provider in v0.2.
- **Agent writes:** v0.2 allows *annotations only* (recategorize, tag, note) under a separate OAuth scope that is off by default. Agents never touch connections or credentials, and nothing can move money. That last rule is permanent and also applies to extensions.
- **Extensions:** tiered. v0.2 adds saved parameterized queries (which serve as MCP tools and widgets) and categorization rules. v0.3 adds code extensions.
- **UI:** see [docs/ui-design.md](docs/ui-design.md). **Review findings and v0.1 scope:** see [docs/design-review.md](docs/design-review.md) §6.

## Status (Nov 30, 2026)

**Built and tested locally against Postgres 16 with the Demo provider:**
- Provider interface (`lib/providers/types.ts`) with Plaid and Demo; sync core applies batches transactionally; the lease and re-run logic was checked under contention
- Schema with internal ids, three-level categories, `is_transfer`, settings, timezone and base currency; build-time migration runner (skips preview builds)
- Every MCP tool (11), including `query_sql` under a separate `agent_reader` login (tested against role-escalation attempts)
- Dashboard: Overview, Transactions, Spending, Investments, Settings, plus public `/setup` with self-running checks, login, OAuth consent
- Zero-config secrets: HKDF from `SUPABASE_SECRET_KEY`; `CRON_SECRET` optional

**Not yet verified on real infrastructure** (first end-to-end deploy):
- `agent_reader` login through Supavisor (`agent_reader.<ref>` user)
- Supabase OAuth 2.1 server with claude.ai: discovery via our protected-resource metadata, consent redirect, JWT claims (`sub`, `client_id`)
- `listGrants` / `revokeGrant` client fields used on the Settings page
- Plaid Sandbox: Link, webhooks (signature verification), `/sandbox/public_token/create`
- Vercel Supabase integration env var names (`SUPABASE_SECRET_KEY` vs `SUPABASE_SERVICE_ROLE_KEY`; both handled)

**Next (v0.2):** categorization rules and saved queries (extension tier 1), annotations scope for agents, SimpleFIN provider, CSV import, transaction detail drawer.
