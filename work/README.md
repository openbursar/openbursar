# Work tracker

Local tracking for OpenBursar work. One file per workstream in this folder; this index is the summary.
Each workstream file has: goal, status, branch, checklist, decisions, open questions, and a log.

| # | Workstream | File | Owner | Branch | Status |
|---|---|---|---|---|---|
| 1 | SimpleFIN provider | [simplefin.md](simplefin.md) | subagent | `work/simplefin` | **merged** (tests re-run in main: pass) |
| 2 | Rules + saved queries (extension tier 1) | [rules-and-queries.md](rules-and-queries.md) | subagent | `work/rules-queries` | in progress |
| 3 | CSV import provider | [csv-import.md](csv-import.md) | subagent | `work/csv-import` | in progress |
| 4 | Tests + CI | [tests-ci.md](tests-ci.md) | subagent | `work/tests-ci` | in progress |
| 5 | Agent annotations scope | [annotations.md](annotations.md) | main session | — | not started (after 2 merges) |
| 6 | First real deploy + verification | [deploy-verification.md](deploy-verification.md) | Don + main session | — | blocked on repo transfer + deploy |

Integration branch: `claude/awesome-gates-qw6l8g`. Workstream branches are merged into it after review.

## Migration numbers (reserved to avoid collisions)
- `0004_rules_queries.sql` — workstream 2
- `0005_csv_import.sql` — workstream 3 (only if needed)

## Log
- Nov 30: SimpleFIN merged. Follow-ups: relink flow for a new token (currently creates a duplicate connection); Reconnect button for SimpleFIN `needs_reauth`; account-type override UI.
- Note: agent worktrees were created from the initial commit; agents rebased onto `fe79d58`. Verify the base before merging.
