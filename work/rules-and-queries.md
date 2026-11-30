# rules-and-queries
**Status:** implemented and tested locally (branch `work/rules-queries`), awaiting review/merge.
**Goal:** extension tier 1: categorization rules (`fin.rules`) and saved parameterized read-only queries (`fin.saved_queries`) serving as MCP tools, Overview cards and (later) alerts.

## Checklist
- [x] Migration 0004: fin.rules, fin.is_transfer_rule column, agent.transactions view update, fin.rule_matches / fin.apply_rules, fin.saved_queries, 2 example queries
- [x] Rules applied after applyBatch (savepoint; failure only warns) and on rule change; "Re-apply to all"
- [x] Settings "Rules" card (list + match count, add, enable/disable, delete, re-apply)
- [x] lib/db.ts `readonlyQuery(query, maxRows, params)` with typed bind params
- [x] Saved queries: validate at save (runs once with defaults in sandbox), Settings card (create/edit/delete/Test), Overview cards (<=20 rows)
- [x] MCP: `q_<slug>` tools (zod from params) + `list_saved_queries`; `buildServer()` is now async
- [x] Tests (scripts/test-rules-queries.mts), screenshots, tsc, next build

## Decisions
- **is_transfer precedence:** rule > provider. Rules write a separate nullable `is_transfer_rule`; `agent.transactions.is_transfer = coalesce(is_transfer_rule, is_transfer)`. Reason: sync overwrites `is_transfer` every run, and a separate column keeps the provider value so disabling/deleting a rule restores it. A rule can also set false (un-mark a provider transfer). Category: user > rule > provider (unchanged view).
- **Rule ordering:** lowest `priority` wins, then created_at; `category` and `is_transfer` resolved independently. UI creates priority 100 (list order = creation order); no reorder UI yet.
- **Amounts in rules are signed** (money out negative), matching the rest of the schema.
- **Empty match matches nothing** (SQL function and app validation), so a bad rule can't recategorize everything.
- **Param binding:** positional `$1..$n` in params order, sent as real typed bind params (`tx.typed(value, oid)`) through postgres.js extended protocol; values never touch the SQL text. Chosen over `:name` placeholders to avoid writing a SQL tokenizer (quotes, comments, `::` casts) that itself could be a bug source. Types give `$1` a type with no cast needed.
- Date defaults can be relative tokens (`today`, `today-30d`, `month_start`, `year_start`) resolved in the household timezone so example queries don't go stale.
- Sandbox connection parses bigint as number (counts render as numbers).
- Forms submit via onSubmit rather than the form `action` prop: React 19 resets forms after an action, which wiped the SQL on validation errors.
- `list_saved_queries` lists only queries exposed as tools (includes SQL).

## Open questions
- Rule reordering / priority editing UI; rule edit (currently delete + add).
- Test button uses defaults only (no parameter inputs).
- Agents cannot create queries yet (write scope comes with the annotations work).
- Migration redefines `agent.transactions`; other branches that touch that view (annotations, csv import) will conflict textually.

## Log
- Rebased onto fe79d58 (worktree originally started from README-only commit).
- Implemented, tested: 22 integration checks pass (scripts/test-rules-queries.mts), MCP tools/list + calls via /api/mcp, Playwright screenshots, tsc, next build.
