# OpenBursar

**Let the AI you already use read your finances.**

OpenBursar keeps your bank, card and brokerage accounts in a database you own, and gives your AI assistant a read-only connector to it. Your assistant can read your accounts but can't change them or move money; only you make changes, from your own dashboard. A short setup puts it on your own Cloudflare account, which runs it and keeps it online for you.

- **Ask your assistant.** OpenBursar is a remote MCP server with sign-in and a consent page. Personal agents such as Claude Duet, dots in ChatGPT and Muse, as well as Claude, ChatGPT and other MCP clients, can answer questions like *"how much did we spend on restaurants this quarter vs last?"* or *"what's my allocation?"*
- **Or read it yourself.** A private dashboard shows net worth over time, spending, transactions and holdings, from the same numbers.

Every deployment belongs to you alone. It uses your database, your provider keys and your login. Nobody else, including the maintainers, ever sees your data.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/openbursar/openbursar)

![Overview](docs/screenshots/overview.png)

## Setup (about 10 minutes)

1. **Click Deploy to Cloudflare.** It copies this repository into your GitHub account, creates the database and storage, and builds your site. It asks for one secret, `OWNER_PASSPHRASE`: one long random phrase (12+ characters, ideally 20+). Keep it in a password manager.
2. **Open your site** and claim it: enter the passphrase once and create a passkey.
3. **Choose a data source** on the setup checklist: Plaid, SimpleFIN + SnapTrade, or the demo household — or click **Skip for now** to explore the dashboard first (you can also import a CSV file anytime from **Import**).
4. **Connect your AI assistant**: add `https://<your-site>/api/mcp` as a custom connector and approve it with your passkey.

You need Cloudflare and GitHub accounts. The Workers Free plan works; Workers Paid ($5/month) is recommended for more headroom.

Step by step: [docs/setup.md](docs/setup.md). Connecting assistants: [docs/connect-your-assistant.md](docs/connect-your-assistant.md).

**Rather run it on your own machine?** OpenBursar also runs as a Docker container with one SQLite file: see [docs/docker.md](docs/docker.md). Agents on the same machine can connect over stdio without public HTTPS: see [docs/local-mcp.md](docs/local-mcp.md).

## What you get

| | |
|---|---|
| **History** | Daily balance and holdings snapshots build net-worth and portfolio history, plus up to 24 months of transactions on the first Plaid sync. |
| **Agent-ready** | MCP tools: `overview`, `search_transactions`, `spending_summary`, `get_net_worth`, `get_holdings`, `get_portfolio_history`, `get_investment_activity`, `find_recurring`, `list_accounts`, `refresh`, a read-only `query_sql`, and your own saved queries (`list_saved_queries`, `q_<slug>`). Installed plugins can add more. |
| **Passkey login** | No passwords and no Google or GitHub OAuth app to create. You claim the site with a setup code and a passkey. |
| **A standard connector** | The MCP endpoint speaks OAuth 2.1 with dynamic client registration, so assistants register themselves. You approve each one once, on a consent page that shows where it will return to. |
| **Read-only** | No code path moves money. |
| **Try before you connect** | One click loads a demo household with 13 months of data, so you can try the dashboard and your assistant before you have any bank keys. |
| **Pluggable providers** | [Plaid](docs/plaid.md) is the default (banks, cards and brokerages in one). [SimpleFIN](docs/simplefin.md) (about $15/year, banks and cards) plus [SnapTrade](docs/snaptrade.md) (free Personal tier, brokerages) is the no-approval alternative. [CSV import](docs/csv-import.md) and demo data are included. Providers only fetch and normalize data; the core does the rest. |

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

See [docs/security.md](docs/security.md). Report vulnerabilities privately through GitHub Security Advisories (see [SECURITY.md](SECURITY.md)).

## Feedback

- **Ask a question:** [Q&A in Discussions](https://github.com/openbursar/openbursar/discussions/new?category=q-a).
- **Suggest an idea:** [Ideas in Discussions](https://github.com/openbursar/openbursar/discussions/new?category=ideas).
- **Report a bug:** open an issue with the [bug form](https://github.com/openbursar/openbursar/issues/new?template=bug.yml).
- **Show what you built:** rules, saved queries and plugins go in [Show and tell](https://github.com/openbursar/openbursar/discussions/categories/show-and-tell).
- **Report a security problem:** privately — see [SECURITY.md](SECURITY.md).

Releases and breaking changes are posted in [Announcements](https://github.com/openbursar/openbursar/discussions/categories/announcements). Posting needs a free GitHub account. Posts are public, so leave out balances, account numbers, transactions, tokens and your site's address.

## Updates

Cloudflare's Deploy button creates a standalone copy in your GitHub account (not a fork), so GitHub's **Sync fork** button isn't available. To update, add this repository as `upstream`, pull its `release` branch, and push:

```bash
git clone https://github.com/<your-username>/openbursar.git && cd openbursar
git remote add upstream https://github.com/openbursar/openbursar.git   # first time only
git pull --no-rebase upstream release
git push
```

Workers Builds redeploys on push, and `npm run deploy` applies any new database migrations. Your data stays in your D1 database. See [docs/setup.md#updates](docs/setup.md#updates).

## Local development

```bash
npm install
cp .dev.vars.example .dev.vars   # set OWNER_PASSPHRASE to any 12+ character string
npm run migrate:local            # apply migrations to a local D1
npm run dev                      # build the client bundle and run in the local Workers runtime (wrangler dev)
```

For contributors: the Node server that the Docker image packages builds with `npm run build && npm run build:server` and runs with `node dist/server.mjs` (Node 22.5 or later). This is for working on the code. To run your own copy outside Cloudflare, use Docker ([docs/docker.md](docs/docker.md)); a plain Node install is not supported.

## Testing

```bash
npm run test:unit    # no database
npm test             # unit, D1 database, MCP/query_sql and server tests
npm run test:node    # the same database tests on node:sqlite
npm run test:server  # the built Node server
npm run typecheck
npx wrangler deploy --dry-run   # prints the Worker bundle size
npm run check:docs   # links and anchors in README and docs/, and every label in docs/ui-labels.txt
```

`npm test` uses a built-in test passphrase; CI sets `OWNER_PASSPHRASE=ci-test-passphrase-0000000000`. Tests run in Node's built-in `node:test` against an in-memory local D1 (wrangler's `getPlatformProxy`), so they need no database service and no network. CI (`.github/workflows/ci.yml`) runs typecheck, tests, the docs check, the client build and a dry-run deploy that prints the bundle size on every push and pull request.

`npm run check:docs` fails on a link to a missing file, an anchor with no matching heading, or a line in `docs/ui-labels.txt` that no longer appears in `src/` or `lib/`. It doesn't understand links with a `?query`, reference-style links (`[text][ref]`) or `_underscore_` emphasis in headings, so write docs without them.

## Status

v0.1, in active development. Contributions are welcome, especially new providers. See [DESIGN.md](DESIGN.md).

## License

[MIT](LICENSE)
