# OpenBursar

**Your own finance dashboard and MCP server, on your own Cloudflare account.**

OpenBursar connects your bank, credit card and brokerage accounts, keeps a full history in your own database, and gives you two ways in:

- **A private dashboard**: net worth over time, spending, transactions, holdings.
- **A remote MCP server**: Claude (claude.ai, Claude Code, the API) or any MCP client can answer questions like *"how much did we spend on restaurants this quarter vs last?"* or *"what's my allocation?"*

Every deployment belongs to you alone. It uses your database, your provider keys and your login. Nobody else, including the maintainers, ever sees your data.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/openbursar/openbursar)

![Overview](docs/screenshots/overview.png)

## What you get

| | |
|---|---|
| **History** | Daily balance and holdings snapshots build net-worth and portfolio history, plus up to 24 months of transactions on the first sync. |
| **Agent-ready** | MCP tools: `overview`, `search_transactions`, `spending_summary`, `get_net_worth`, `get_holdings`, `get_portfolio_history`, `get_investment_activity`, `find_recurring`, `list_accounts`, `refresh`, a read-only `query_sql`, and your own saved queries (`list_saved_queries`, `q_<slug>`). |
| **Passkey login** | No passwords and no Google or GitHub OAuth app to create. You claim the site with a setup code and a passkey. |
| **OAuth that just works** | The MCP endpoint speaks OAuth 2.1 with dynamic client registration. Add it as a custom connector in claude.ai and approve it once. |
| **Read-only** | No code path moves money. |
| **Try before you connect** | One click loads a demo household with 13 months of data, so you can test the dashboard and Claude before you have any bank keys. |
| **Pluggable providers** | [Plaid](docs/plaid.md) is the default (banks, cards and brokerages in one). [SimpleFIN](docs/simplefin.md) (about $15/year, banks and cards) plus [SnapTrade](docs/snaptrade.md) (free Personal tier, brokerages) is the no-approval alternative. [CSV import](docs/csv-import.md) and demo data are included. Providers only fetch and normalize data; the core does the rest. |

## Setup (about 10 minutes)

1. **Click Deploy to Cloudflare.** It copies this repo into your GitHub account, creates the D1 database and KV namespace, and sets up Workers Builds so every push redeploys. You'll be asked for one secret: `OWNER_PASSPHRASE` (12+ characters, ideally 20+). It is also your setup code, so keep it in a password manager.
2. **Open your site** (`https://openbursar.<your-subdomain>.workers.dev`). Enter the setup code and create a passkey. The setup page then walks you through the rest:
   - Choose a data source. Default: paste your [Plaid](https://dashboard.plaid.com) keys (Sandbox works immediately). Or use SimpleFIN + SnapTrade, import a CSV, or load demo data.
   - Connect an account.
   - Add `https://<your-site>/api/mcp` to Claude as a custom connector.

You need a Cloudflare account and a GitHub account, plus a data provider. The Workers Free plan works; Workers Paid ($5/month) is recommended for more CPU and bundle-size headroom.

Full walkthrough: [docs/setup.md](docs/setup.md). Plaid details: [docs/plaid.md](docs/plaid.md). Connecting Claude and other clients: [docs/connect-claude.md](docs/connect-claude.md).

## How it works

```
Providers (Plaid, SimpleFIN, SnapTrade, CSV, demo) ──► sync core ──► D1 (SQLite)  fin_* tables (private)
        ▲ webhooks / daily Cron Trigger                                          agent_* views (stable contract)
                                                                                      │
   One Cloudflare Worker (Hono + hono/jsx):      /         dashboard  ◄──────────────┤
                                                   /api/mcp  MCP server ◄─────────────┘
   KV: OAuth clients, grants and tokens        Passkeys: owner login        OAuth 2.1: MCP clients
```

The dashboard and the MCP tools read the **same** SQL views (`agent_*`), so people and agents always see the same numbers. Money is stored as integer cents. Sign convention everywhere: **negative = money out**. See [work/cloudflare.md](work/cloudflare.md) for the current architecture and [DESIGN.md](DESIGN.md) for the original design, provider interface and roadmap.

## Security

- Provider credentials are encrypted with AES-256-GCM. The keys are derived (HKDF) from `OWNER_PASSPHRASE`, which only exists as a Worker secret, never in the database.
- Owner login is a passkey. MCP access needs the owner to approve each app on a consent screen that shows its real redirect host. Connected apps can be revoked in Settings.
- `query_sql` accepts one `SELECT` over the `agent_*` views only, with a 500-row cap.
- Plaid webhooks are verified (ES256 JWT plus body hash).

See [docs/security.md](docs/security.md). Report vulnerabilities privately through GitHub Security Advisories.

## Updates

Your copy tracks this repo's `release` branch. To update, use **Sync fork** on GitHub (or open a pull request from `openbursar/openbursar:release` into your repo). Workers Builds redeploys, and `npm run deploy` applies any new database migrations. Your data stays in your D1 database.

## Local development

```bash
npm install
cp .dev.vars.example .dev.vars   # set OWNER_PASSPHRASE to any 12+ character string
npm run migrate:local            # apply migrations to a local D1
npm run dev                      # build the client bundle and run in the local Workers runtime (wrangler dev)
```

## Local MCP

Local agents (Claude Desktop, Claude Code) can connect without public HTTPS or OAuth, over stdio (`node dist/server.mjs mcp`) or localhost HTTP with `MCP_TOKEN`. See [docs/local-mcp.md](docs/local-mcp.md) for copy-paste configs.

## Testing

```bash
npm run test:unit    # no database
npm test             # unit + D1 database + MCP/query_sql tests
npm run typecheck
```

Tests run in Node's built-in `node:test` against an in-memory local D1 (wrangler's `getPlatformProxy`), so they need no database service and no network. CI (`.github/workflows/ci.yml`) runs typecheck, tests, the client build and a bundle-size check on every push and pull request.

## Status

v0.1, in active development. Contributions are welcome, especially new providers. See [DESIGN.md](DESIGN.md).

## License

[MIT](LICENSE)
