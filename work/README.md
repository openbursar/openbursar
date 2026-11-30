# Work tracker

Local tracking for OpenBursar work. One file per workstream in this folder; this index is the summary.
Each workstream file has: goal, status, branch, checklist, decisions, open questions, and a log.

| # | Workstream | File | Owner | Branch | Status |
|---|---|---|---|---|---|
| 1 | SimpleFIN provider | [simplefin.md](simplefin.md) | subagent | `work/simplefin` | **merged** (tests re-run in main: pass) |
| 2 | Rules + saved queries (extension tier 1) | [rules-and-queries.md](rules-and-queries.md) | subagent | `work/rules-queries` | **merged** |
| 3 | CSV import provider | [csv-import.md](csv-import.md) | subagent | `work/csv-import` | **merged** |
| 4 | Tests + CI | [tests-ci.md](tests-ci.md) | subagent | `work/tests-ci` | **merged** |
| 7 | SnapTrade provider (investments, free personal tier) | [snaptrade.md](snaptrade.md) | subagent | `work/snaptrade` | done, ready for review |
| 8 | SimpleFIN holdings + setup reorder (SimpleFIN+SnapTrade default) | [simplefin-holdings.md](simplefin-holdings.md) | subagent | `work/simplefin-holdings` | **merged** |
| 9 | **Cloudflare port** (spike first) | [cloudflare.md](cloudflare.md) | subagent + main | `work/cf-spike` → `cloudflare` | spike **merged**; port in progress: `work/cf-foundation`, `work/cf-auth` |
| 5 | Agent annotations scope | [annotations.md](annotations.md) | main session | — | ready to start |
| 6 | First real deploy + verification | [deploy-verification.md](deploy-verification.md) | Don + main session | — | Supabase project `openbursar` created; waiting on repo transfer, `release` branch OK, Supabase↔Vercel link |

Integration branch: `claude/awesome-gates-qw6l8g`. Workstream branches are merged into it after review.

## Migration numbers (reserved to avoid collisions)
- `0004_rules_queries.sql` — workstream 2
- `0005_csv_import.sql` — workstream 3 (only if needed)

## Log
- Nov 30: SimpleFIN merged. Follow-ups: relink flow for a new token (currently creates a duplicate connection); Reconnect button for SimpleFIN `needs_reauth`; account-type override UI.
- Note: agent worktrees were created from the initial commit; agents rebased onto `fe79d58`. Verify the base before merging.
- Nov 30: rules+queries, tests+CI, CSV import merged. Conflicts in settings page / provider registry resolved (kept all providers).
  Test fixes after merge: category_rule is now owned by the rules engine; tools/list includes list_saved_queries + q_* tools.

## Follow-up backlog (from agent reports)
- Spending totals ignore currency/hidden accounts (todo test in tests/db/queries.test.ts) — needs a design decision
- `sync_requested_at` left after the last pass waits for the next cron; misleading skip message for disconnected ids
- SimpleFIN: relink flow; Reconnect button for needs_reauth; account-type override
- Rules: edit/reorder UI; saved-query Test with param inputs; `agent.transactions` redefined in 0004 (future migrations must build on it)
- CSV: optional "current balance" for accounts without a balance column; card payments w/o category not marked transfer (rules can); closed CSV accounts count in net worth (hide)
- Not covered by tests: Plaid network + webhook JWT, Supabase OAuth path, dashboard pages, cron/webhook routes, isOwner/admitOwner
- Nov 30: SnapTrade + SimpleFIN holdings/onboarding merged (suite: 248 pass, 0 fail, 1 todo). First Vercel deploy (`openbursar-app`):
  fixed 500s on an unconfigured deploy (getOwner now tolerates missing Supabase/DB env; / → /setup). Saw a Vercel
  "Security Checkpoint" 403 on API routes after rapid polling — re-test that claude.ai/Plaid aren't challenged.
