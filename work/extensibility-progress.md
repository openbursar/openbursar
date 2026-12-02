# Extensibility build progress

Plan: docs/extensibility.md §12. Each milestone = branch `ext/*` off `main`, in its own worktree, opened as a PR into `main` and merged by the OpenBursar Lead. (Until 2026-11-30: off `cloudflare`, merged locally and pushed, which auto-deployed.)

Order: see docs/extensibility.md §12.9 (plugins first): A1a, B1 → A1b, A1c, A2, S1, C4a → A3, F1a → F1b → F1c → Z1 → K1 → C1 → …

| Milestone | Status | Notes |
|---|---|---|
| A1a Node entry | merged | src/node.ts, dist/server.mjs; OAuth works on Node via cloudflare:workers stub |
| B1 Contract snapshot | merged | 0006 agent_meta; contract test |
| A1b Node hardening | merged | BASE_URL validation, passphrase file, localhost cookies |
| A1c Read-only worker | merged | child process w/ SIGKILL timeout (node:sqlite has no interrupt) |
| S1 Fresh-auth gate | merged | requireFreshAuth(c); lead fixed localhost cookies |
| C4a Owner data core | merged | 0008 fin_data/agent_data; lib/data.ts dataFor(ns) |
| A2 Scheduler + backup | merged | staleness scheduler, `backup` subcommand |
| F1a Plugin tools | merged | plugins/<id>/index.js, x_<id>_ tools, +2 KiB |
| F1b Connect forms | merged | generic ConnectForm, multiline fields, redirect kind |
| F1c Plugin providers + Z1 RentCast | merged | plugin providers, Settings > Plugins, boolean fields; examples/plugins/rentcast (+1.8 KiB) |
| A3 Docker image | merged | CI-verified only (no daemon here) |
| L1 Local MCP | merged | stdio `mcp` subcommand; refresh needs passphrase |
| K1 Categories + review state | in progress (not merged) | 0011 fin_categories + agent_categories view, reviewed_at, lib/categories.ts, lib/transactions.ts; no UI, no MCP write tool |
| Benchmark (S&P 500) | in review | 0012 fin_benchmarks; lib/benchmark.ts (FRED CSV, hardened fetch, refresh from runScheduledSync, benchmarkSeries); no UI yet |
| Portfolio TWR series | in review | lib/portfolio-return.ts (Modified Dietz TWR, flow allowlist, coverage/value_change fallback, unit + DB tests); no UI yet |
