# Security policy

## Report a vulnerability privately

Report vulnerabilities privately using [GitHub private vulnerability reporting](https://github.com/openbursar/openbursar/security/advisories/new) (**Security → Advisories → Report a vulnerability** on this repository).

Do not post it in an issue or a discussion.

## What to include

- What you found and its potential impact.
- How to reproduce it (using demo or synthetic data).
- Which version you tested and which way of running it (Cloudflare, Docker on your machine, or Docker on a public server).

Do not include real financial data or live tokens.

## What is in scope

The OpenBursar app, its MCP server, and its setup tooling.

See [docs/security.md](docs/security.md) for how OpenBursar protects data. Vulnerabilities in third-party financial providers (Plaid, SimpleFIN, SnapTrade) or third-party AI assistants should be reported directly to those vendors.
