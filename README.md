# OpenBursar

**Your own finance dashboard and MCP server, on your own Vercel + Supabase.**

OpenBursar connects your bank, credit card and brokerage accounts, keeps a full history in your own database, and gives you two ways in:

- **A private dashboard**: net worth over time, spending, transactions, holdings.
- **A remote MCP server**: Claude (claude.ai, Claude Code, the API) or any MCP client can answer questions like *"how much did we spend on restaurants this quarter vs last?"* or *"what's my allocation?"*

Every deployment belongs to you alone. It uses your database, your provider keys and your login. Nobody else, including the maintainers, ever sees your data.

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fopenbursar%2Fopenbursar&project-name=openbursar&repository-name=openbursar&env=OWNER_EMAILS&envDescription=The%20email%20address%28es%29%20allowed%20to%20sign%20in%2C%20comma-separated.%20Everything%20else%20is%20set%20up%20in%20the%20app.&envLink=https%3A//github.com/openbursar/openbursar/blob/main/docs/setup.md&stores=%5B%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22supabase%22%2C%22productSlug%22%3A%22supabase%22%2C%22protocol%22%3A%22storage%22%7D%5D)

![Overview](docs/screenshots/overview.png)

## What you get

| | |
|---|---|
| **History** | Daily balance and holdings snapshots build net-worth and portfolio history, plus up to 24 months of transactions on the first sync. |
| **Agent-ready** | 11 MCP tools: `overview`, `search_transactions`, `spending_summary`, `get_net_worth`, `get_holdings`, `get_portfolio_history`, `get_investment_activity`, `find_recurring`, `list_accounts`, `refresh`, and a sandboxed read-only `query_sql`. |
| **OAuth that just works** | Uses Supabase Auth's OAuth 2.1 server. Add it as a custom connector in claude.ai and approve it once. |
| **Read-only** | No code path moves money. |
| **Try before you connect** | One click loads a demo household with 13 months of data, so you can test the dashboard and Claude before you have any bank keys. |
| **Pluggable providers** | Default path for self-hosters: SimpleFIN for banks (no approval needed, [about $15/year](docs/simplefin.md)) plus SnapTrade for investments (free Personal tier, [docs/snaptrade.md](docs/snaptrade.md)). Plaid is the advanced all-in-one option. CSV import and a Demo provider are included too. Providers only fetch and normalize data; the core does the rest. |

## Setup (about 10 minutes)

1. **Click Deploy.** Vercel copies this repo, creates a Supabase database through the integration, and asks for one value: `OWNER_EMAILS`, the email(s) allowed to sign in. The first build sets up the database.
2. **Open your site.** The setup page checks everything itself and walks you through the rest:
   - Point Supabase's sign-in emails at your site (Site URL plus one redirect URL).
   - Sign in with your email.
   - Choose a data source. Recommended: **SimpleFIN for banks plus SnapTrade for investments** (no approval; about $15/year for SimpleFIN, SnapTrade Personal is free). Advanced: paste your [Plaid](https://dashboard.plaid.com) keys instead (checked on the spot and stored encrypted; real accounts need Plaid Production approval). Or load demo data to look around.
   - Connect an account.
   - Turn on Supabase's OAuth server, then add `https://<your-app>/api/mcp` to Claude.

Full walkthrough: [docs/setup.md](docs/setup.md). Moving Plaid from Sandbox to real accounts: [docs/plaid.md](docs/plaid.md). Connecting Claude and other clients: [docs/connect-claude.md](docs/connect-claude.md).

## How it works

```
Providers (Plaid, Demo, …) ──► sync core ──► Supabase Postgres   fin.*   tables (private)
        ▲ webhooks / daily cron                                   agent.* views (stable contract)
                                                                       │
            Vercel (Next.js):  /         dashboard  ◄──────────────────┤
                               /api/mcp  MCP server ◄──────────────────┘   Supabase Auth: login + OAuth 2.1
```

The dashboard and the MCP tools read the **same** SQL views (`agent.*`), so people and agents always see the same numbers. Sign convention everywhere: **negative = money out**. See [DESIGN.md](DESIGN.md) for the architecture, the provider interface and the roadmap.

## Security

- Provider credentials are encrypted with AES-256-GCM. The key is derived from a secret that only exists in your Vercel environment.
- Data tables live in a schema that Supabase's Data API doesn't expose, with RLS on and no policies.
- MCP access requires an owner to approve the request on a consent screen that shows the app's real redirect host. Connected apps can be revoked in Settings.
- `query_sql` runs under its own Postgres login. It can only `SELECT` from `agent.*`, in a read-only transaction with a 5-second timeout.
- Plaid webhooks are verified (ES256 JWT plus body hash).

See [docs/security.md](docs/security.md). Report vulnerabilities privately through GitHub Security Advisories.

## Local development

```bash
npm install
cp .env.example .env.local     # set POSTGRES_URL to a local Postgres; TOKEN_ENC_KEY to anything
node scripts/migrate.mjs       # create the schema
npx tsx --env-file=.env.local scripts/dev-demo.ts   # demo data
# DEV_OWNER_BYPASS=1 in .env.local skips sign-in locally (never active in production builds)
npm run dev
```

## Testing

```bash
npm run test:unit    # formatting, charts, crypto, Plaid mapping: no database, ~2 s
POSTGRES_URL=postgres://postgres@localhost:5432/openbursar_test npm test   # everything
```

`npm test` applies the migrations, then runs unit, database and MCP tests (Node's built-in `node:test` via `tsx`, no extra dependencies, about 15 s). The database tests **truncate the `fin` tables**, so `POSTGRES_URL` must point at a throwaway database whose name contains `test`. The migration tests also create and drop their own `ob_test_*` databases, so the login needs `CREATEDB`. All other settings (`TOKEN_ENC_KEY`, `MCP_TOKEN`, ...) default to test values (see `tests/env.mjs`); no sign-in bypass is needed. Run a single file with `POSTGRES_URL=... node --import tsx --experimental-test-module-mocks --test tests/db/sync.test.ts`.

CI (`.github/workflows/ci.yml`) runs typecheck, migrations, `npm test` and `next build` on every push and pull request, against a stock `postgres:16` service, once as-is (no Supabase `anon`/`authenticated` roles) and once with those roles created.

## Status

v0.1, in active development. Contributions are welcome, especially new providers. See [DESIGN.md](DESIGN.md).

## License

[MIT](LICENSE)
