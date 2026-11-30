# Open Ledger

**Your own finance dashboard and MCP server, deployed to your own Vercel + Supabase.**

Open Ledger connects your bank, credit card and brokerage accounts through [Plaid](https://plaid.com), keeps a full history in your Supabase database, and gives you two ways in:

- **A private dashboard**: net worth over time, transactions, spending, holdings.
- **A remote MCP server**: let Claude (claude.ai, Claude Code, the API) or any MCP client answer questions like *"how much did we spend on restaurants this quarter vs last?"* or *"what's my allocation drift?"*

Every deployment is **yours alone**. You use your own Plaid keys, your own database and your own login. No one else, including the maintainers, ever sees your data.

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A//github.com/zhaodong2013062/financialtracker&project-name=open-ledger&repository-name=open-ledger&env=PLAID_CLIENT_ID,PLAID_SECRET,PLAID_ENV,OWNER_EMAILS,TOKEN_ENC_KEY,CRON_SECRET&envDescription=Plaid%20keys%20from%20dashboard.plaid.com%20%28PLAID_ENV%3A%20sandbox%20or%20production%29.%20OWNER_EMAILS%3A%20who%20may%20sign%20in.%20TOKEN_ENC_KEY%20and%20CRON_SECRET%3A%20run%20%60openssl%20rand%20-hex%2032%60%20for%20each.&envLink=https%3A//github.com/zhaodong2013062/financialtracker/blob/main/docs/setup.md&stores=%5B%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22supabase%22%2C%22productSlug%22%3A%22supabase%22%2C%22protocol%22%3A%22storage%22%7D%5D)

## What you get

| | |
|---|---|
| **History** | Daily balance and holdings snapshots build net-worth and portfolio history from day one, plus up to 24 months of transactions on first sync. |
| **Agent-ready** | 11 MCP tools: `overview`, `search_transactions`, `spending_summary`, `get_net_worth`, `get_holdings`, `get_portfolio_history`, `get_investment_activity`, `find_recurring`, `list_accounts`, `refresh`, and a sandboxed read-only `query_sql`. |
| **OAuth that just works** | Uses Supabase Auth's OAuth 2.1 server. Add it as a custom connector in claude.ai and approve it once. |
| **Read-only** | There is no code path that moves money. Plaid products used: Transactions and Investments. |
| **Cheap** | Runs on the Vercel and Supabase free tiers. Plaid pricing depends on your plan; see [docs/plaid.md](docs/plaid.md). |

## Setup (about 15 minutes)

1. **Get Plaid keys.** Sign up at [dashboard.plaid.com](https://dashboard.plaid.com) and copy your `client_id` and Sandbox secret. Start with Sandbox; switching to Production is covered in [docs/plaid.md](docs/plaid.md).
2. **Click Deploy.** Vercel clones this repo, creates a Supabase database for you, and asks for:
   - `PLAID_CLIENT_ID`, `PLAID_SECRET`, `PLAID_ENV` (`sandbox` or `production`)
   - `OWNER_EMAILS`: the email(s) allowed to sign in, comma-separated
   - `TOKEN_ENC_KEY` and `CRON_SECRET`: run `openssl rand -hex 32` once for each
3. **Finish setup in the app.** Open your deployment and sign in. A checklist walks you through the three Supabase Auth settings that can't be automated yet: Site URL, enabling the OAuth server, and dynamic client registration.
4. **Connect accounts** on the Settings page (Plaid Link).
5. **Connect Claude.** In claude.ai, go to Settings → Connectors → Add custom connector and paste `https://<your-app>/api/mcp`. See [docs/connect-claude.md](docs/connect-claude.md) for Claude Code and other clients.

Full walkthrough: [docs/setup.md](docs/setup.md).

## How it works

```
Plaid ──webhooks──► Vercel (Next.js) ──► Supabase Postgres  (fin.* tables, agent.* views)
                     ├─ /            dashboard          ▲
                     ├─ /api/mcp     MCP server ────────┘   Supabase Auth (login + OAuth 2.1)
                     └─ daily cron   balance/holdings snapshots
```

The dashboard and the MCP tools read the **same** SQL views (`agent.*`), so people and agents always see the same numbers. Sign convention everywhere: **negative = money out**.

## Security

- Plaid access tokens are encrypted with AES-256-GCM using `TOKEN_ENC_KEY` before they're stored.
- Data tables live in a schema Supabase's Data API doesn't expose, with RLS on and no policies.
- MCP access requires an OAuth consent from an owner. The optional static `MCP_TOKEN` is meant for local or CLI use.
- `query_sql` runs as a separate login role that can only `SELECT` from the `agent.*` views, in a read-only transaction with a 5s timeout.
- Plaid webhooks are verified (ES256 JWT plus body hash).

See [docs/security.md](docs/security.md). Please report vulnerabilities privately through GitHub Security Advisories.

## Local development

```bash
npm install
cp .env.example .env.local        # point POSTGRES_URL at a local Postgres
node scripts/migrate.mjs           # create schema
node scripts/seed-demo.mjs         # fake accounts, 400 days of data
MCP_TOKEN=dev npm run dev
```

## Status

v0.1 is in active development. US institutions only for now, via Plaid. Contributions are welcome; see [DESIGN.md](DESIGN.md) for architecture and the roadmap.

## License

[MIT](LICENSE)
