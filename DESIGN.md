# Financial Tracker MCP — Design

A single-user, read-only service that syncs your accounts from Plaid into Supabase and exposes them to AI agents through one remote MCP endpoint on Vercel.

## Goals

- **Lightweight**: one Next.js app, one Supabase database, no queue or worker.
- **Agent-friendly**: a few composable tools that return compact JSON, plus a read-only SQL tool for anything else.
- **Read-only**: nothing can move money. Plaid products used: `transactions`, `investments`, and balances.
- **Fast and cheap**: MCP tools only read Supabase and never call Plaid. Syncing happens in the background.

## Architecture

```
            ┌──────────── Vercel (Next.js) ─────────────┐
 Plaid ───► │ /api/plaid/webhook   verify JWT → sync    │
            │ /api/cron/daily      sync + snapshots     │ ───► Supabase Postgres
            │ /link                one-time Plaid Link  │        (tables, views,
 Agent ───► │ /api/mcp             MCP, Streamable HTTP │         read-only role)
            │ /.well-known/* /oauth/*  (auth, phase 2)  │
            └───────────────────────────────────────────┘
```

- **MCP server**: `mcp-handler` (Vercel's adapter for the official MCP TypeScript SDK), using the Streamable HTTP transport and stateless mode, so it runs fine on serverless functions.
- **Linking accounts**: a `/link` page protected by `ADMIN_PASSWORD` opens Plaid Link. The server exchanges `public_token` for an `access_token` and stores it encrypted. You use this page once per bank.
- **Syncing**:
  - Transactions use `/transactions/sync` with a stored cursor. It is incremental and handles added, modified and removed transactions.
  - The Plaid webhook `SYNC_UPDATES_AVAILABLE` starts a sync right away. Verify the `Plaid-Verification` JWT.
  - A daily Vercel Cron job runs as a backstop. It also writes **snapshots**:
    - balances from `/accounts/get` (cached balances, so no per-call balance fee)
    - holdings from `/investments/holdings/get`
    - investment transactions from `/investments/transactions/get`
  - The daily snapshots are your **history**. Plaid only reports current holdings, so net worth and portfolio history build up from the day you start.
- **Secrets**: Plaid access tokens are encrypted with AES-256-GCM. The key is `TOKEN_ENC_KEY` in Vercel env vars, so a database leak alone does not expose them. The app reaches Supabase with the service-role key, server-side only. RLS is on and has no policies, so the anon key gets nothing.

## Auth

You are the only user, so auth only needs to answer one question: is this caller your agent? Every path ends in one `verifyToken()` check.

**Phase 1: static bearer token (start here).** Generate a long random `MCP_TOKEN` and have the agent send `Authorization: Bearer <token>`. This works with Claude Code (`claude mcp add --transport http ... --header`), the Agent SDK, and the Messages API MCP connector (`authorization_token`). It takes about 10 lines of code.

**Phase 2: minimal OAuth 2.1, only if the client requires it.** claude.ai custom connectors and some hosted agents only connect through OAuth with Dynamic Client Registration. In that case, add a tiny single-user authorization server to the same app:

- `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server` metadata (`mcp-handler` provides helpers for both)
- `POST /oauth/register`: DCR that accepts any client but only allows redirect URIs on an allowlist (e.g. `https://claude.ai/api/mcp/auth_callback`)
- `GET /oauth/authorize`: a passphrase page. Entering `ADMIN_PASSWORD` issues a PKCE-bound code
- `POST /oauth/token`: issues opaque access and refresh tokens. Store their hashes in an `oauth_tokens` table, so they are easy to revoke

That comes to about 200 lines with no third-party identity provider. Supabase Auth's OAuth server is an alternative, but it is more setup than a single-user service needs.

## Schema (Supabase)

| table | key columns |
|---|---|
| `items` | id, plaid_item_id, institution_name, access_token_enc, tx_cursor, status, last_synced_at |
| `accounts` | id, item_id, plaid_account_id, name, mask, type, subtype, currency |
| `transactions` | plaid_transaction_id (pk), account_id, date, authorized_date, amount, merchant_name, name, category (PFC primary/detailed), pending, payment_channel |
| `balance_snapshots` | account_id, date, current, available, limit — unique(account_id, date) |
| `securities` | plaid_security_id, ticker, name, type, close_price, close_price_as_of |
| `holding_snapshots` | account_id, security_id, date, quantity, price, value, cost_basis — unique(account_id, security_id, date) |
| `investment_transactions` | id, account_id, security_id, date, type, subtype, quantity, price, amount, fees |

**Sign convention:** Plaid reports outflows as positive. This app stores `amount` with **negative = money out**, and the tool descriptions say so, so agents don't have to guess.

Views (the agent-facing surface, also used by the SQL tool):
- `v_transactions`: transactions joined to account and institution names
- `v_net_worth_daily`: assets minus liabilities per day, from snapshots
- `v_holdings_latest`: latest holding snapshot with security info and allocation %
- `v_monthly_spending`: month × category totals, excluding transfers and pending

## MCP tools

Each tool is read-only, takes small typed inputs (zod), and returns compact JSON with a row cap and a `truncated` flag.

| tool | purpose |
|---|---|
| `list_accounts` | Accounts with latest balance, type and institution, plus last sync time per item |
| `search_transactions` | Filter by date range, account, category, merchant or free text, amount range and pending; sort; limit (default 50) |
| `spending_summary` | Totals grouped by `category` \| `merchant` \| `month` \| `account` over a date range, with optional comparison to the previous period |
| `get_net_worth` | Current net worth, plus a daily, weekly or monthly series over a range |
| `get_holdings` | Current positions with value, cost basis, unrealized gain and allocation by security, type or account |
| `get_portfolio_history` | Portfolio value series by account or total, built from holding snapshots |
| `get_investment_activity` | Buys, sells, dividends and fees over a range |
| `find_recurring` | Detected subscriptions and bills (Plaid `/transactions/recurring/get`, cached daily) |
| `query_sql` | Escape hatch: one `SELECT` against the `v_*` views, run as a read-only Postgres role with a 5s `statement_timeout` and a 500-row cap |

The server also sends a short `instructions` string at MCP initialize. It covers the sign convention, the date of the earliest snapshot, and when to prefer `query_sql`.

An optional `refresh` tool could start a sync on demand. Leave it out at first: webhooks already keep data fresh, and leaving it out keeps the agent from ever causing Plaid API calls.

## Project layout

```
app/
  api/mcp/route.ts           MCP endpoint (createMcpHandler + withMcpAuth)
  api/plaid/link-token/route.ts
  api/plaid/exchange/route.ts
  api/plaid/webhook/route.ts
  api/cron/daily/route.ts    protected by CRON_SECRET
  link/page.tsx
lib/
  plaid.ts  sync.ts  crypto.ts  db.ts  auth.ts
  tools/*.ts                 one file per tool
supabase/migrations/*.sql
vercel.json                  cron schedule
```

**Env vars:** `PLAID_CLIENT_ID`, `PLAID_SECRET`, `PLAID_ENV`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL_READONLY`, `TOKEN_ENC_KEY`, `MCP_TOKEN`, `ADMIN_PASSWORD`, `CRON_SECRET`

## Build order

1. Supabase migrations: tables, views, and the read-only role
2. Plaid Link flow and token exchange; test it in Sandbox
3. Sync: transactions cursor sync, then the daily snapshot cron, then the webhook
4. MCP endpoint with bearer auth and the tools; test with MCP Inspector, then Claude Code
5. Phase 2 OAuth, only if your agent's client needs it
6. Switch Plaid to Production. This requires Plaid's production approval, and some institutions, such as Chase and Schwab, need extra OAuth registration on Plaid's side.

## Open questions

- Which client hosts your agent? It decides whether phase 2 OAuth is needed. claude.ai connectors need OAuth; Claude Code and the API can use the bearer token.
- Do you want history before your start date? Plaid returns up to 24 months of transactions on the first sync, but holdings history only starts when you do. Older holdings history would need brokerage CSV imports.
