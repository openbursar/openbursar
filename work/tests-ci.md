# tests-ci
**Status:** done, ready for review. **Branch:** `work/tests-ci` (based on `fe79d58`).

## Goal
Fast, dependency-light test suite plus GitHub Actions CI, one command to run (`npm test`).

## Checklist
- [x] Runner: `node:test` + `tsx` (`scripts/test.mjs`; `npm test`, `test:unit`, `test:db`, `migrate`)
- [x] Unit: format, charts, categories, crypto, Plaid mapping helpers
- [x] DB: migrations (twice, failure rollback, roles), Demo sync + idempotency, lease, disconnect, query consistency, readonlyQuery sandbox
- [x] MCP in-process: auth/401/WWW-Authenticate, initialize, tools/list (11), every tool
- [x] CI workflow (postgres:16, matrix plain / with Supabase roles)
- [x] README Testing section

## Decisions
- `node:test`, no vitest: nothing blocked it. `--experimental-test-module-mocks` (Node 22) is used only to stub `next/server`'s `after()` for the in-process MCP route.
- `npm test` needs `POSTGRES_URL` (no default, so nobody wipes a DB by accident); DB helper refuses names without "test".
- Everything runs one file at a time (shared DB).
- "Plain Postgres without anon/authenticated" cannot be reproduced on the shared local cluster (roles are cluster-wide); the migration test asserts the right thing in each case and CI's matrix covers both.
- Demo data is relative to today, so tests derive dates from today (no hard-coded dates).
- Plaid provider: exported pure helpers only (and extracted `recurringIn`); no behavior change.

## Bugs found and fixed
- `scripts/migrate.mjs` required TLS even for localhost (README dev step failed).
- `niceTicks` returned `lo`/`hi` with float dust; `sampleIndexes(n, 1)` returned `[NaN]`.
- `syncConnection` cleared a queued follow-up on the 3rd pass without running it.
- `overview().accounts_by_type` summed balances across currencies.

## Open / not fixed
- Spending queries (`agent.transactions`) ignore currency and hidden accounts (EUR purchase counts as USD spending). Needs a design call; `todo` test in `tests/db/queries.test.ts`.
- `sync_requested_at` is only consumed by the lease holder; a request recorded after the holder's last check but before release (race), or left after the pass cap, waits for the next cron.
- `syncConnection` on a disconnected/unknown id returns "sync in progress; queued a follow-up run" (misleading message).
- Not tested: Plaid network calls and webhook JWT verification, Supabase JWT (OAuth) path of `verifyBearer`, dashboard pages/routes, cron route.

## Log
- Set up runner, unit tests; found charts bugs.
- DB suites: sync/lease/disconnect, queries, readonlyQuery, migrations.
- MCP route driven in-process; CI workflow; README.
