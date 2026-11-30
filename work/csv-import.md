# csv-import
**Status:** implemented and tested locally; ready for review. Branch `work/csv-import` (based on fe79d58).

## Goal
CSV import provider (`csv`, connect kind `upload`) with a 4-step mapping UI at Settings → Data sources → Import CSV (`/settings/import`).

## Checklist
- [x] Parser (quotes, embedded newlines, BOM, CRLF, delimiters, encodings) `lib/csv/parse.ts`
- [x] Mapping/detection, amounts, dates, categories `lib/csv/map.ts`, `categorize.ts`
- [x] Deterministic ids `lib/csv/ids.ts`
- [x] Provider `lib/providers/csv.ts` (registered in `lib/providers/index.ts`)
- [x] Core-side orchestrator `lib/csv/import.ts`; routes `app/api/csv/{preview,import}`
- [x] UI `components/csv-import.tsx` (+ `.css`), page `app/(app)/settings/import/page.tsx`, 2 small insertions in settings page
- [x] Docs `docs/csv-import.md`, samples `docs/samples/*.csv`
- [x] Unit checks `scripts/csv-unit.ts` (39 pass), e2e `scripts/csv-e2e.py`
- [x] Playwright screenshots `docs/screenshots/csv/`
- [x] `tsc --noEmit`, `next build`

## Decisions
- **Flow (providers don't write the DB).** One connection per imported account. The server stores the parsed rows on `connections.cursor.pending` and runs the normal `syncConnection`; `sync()` converts pending to a `SyncBatch` and returns `pending: null`. Core already writes rows and cursor in one transaction, so a failed apply keeps `pending` (retryable) and success clears it atomically. Chosen over a staging table because the provider can only see `conn.cursor`, and over passing rows in `complete()` because `Connected` carries no data. No migration needed (0005 unused). The cursor also keeps the account definition and last balance so cron syncs re-emit the account without wiping its balance.
- **Concurrency.** If cron holds the sync lease and later overwrites the cursor, the importer rewrites pending and re-syncs (up to 5 tries) until `imports` has advanced. Failure on a brand-new account deletes the half-created connection.
- **Dedupe key.** sha256(date | cents | lowercased whitespace-collapsed description | occurrence index within identical rows of the file), unique per connection (core's existing `on conflict`). The importer also pre-filters ids already present so existing rows are not rewritten and counts can be reported (N new, M duplicates). The hash uses the final signed amount, so changing the sign convention between imports makes different ids.
- **Parser.** Hand-written (~90 lines), no dependency: the requirements are small, the code is auditable, it shares no node APIs with the browser preview, and a dependency adds supply-chain surface to a finance app. Not streaming; 5 MB cap keeps it cheap (50k rows import in about 3 s).
- **Server-side trust.** Preview and import both re-parse the uploaded bytes; the mapping is validated (zod + `validateMapping`); size limit is checked on received bytes and again on gunzipped bytes (`maxOutputLength`); row limit in the parser. The browser reuses `lib/csv/map.ts` only to render the preview.
- **Gzip upload.** The browser gzips files over 512 KB (CompressionStream) because Vercel caps request bodies at 4.5 MB while the product limit is 5 MB. Server accepts gzip by magic bytes.
- **Route handlers instead of server actions** for upload: no `bodySizeLimit` config change in `next.config.ts` (shared file; server action default is 1 MB).
- **Balance.** Closing balance per day from the file's own order (newest-first or oldest-first inferred). Latest wins for current balance via `balanceAsOf` so an older file doesn't regress it.
- **Sign.** Bank: negative = out. Card: suggested "positive = out" when >= 75% of amounts are positive.

## Open questions
- Accounts without a balance column have a null balance ($0.00 in lists). Offer an optional "current balance" field?
- Credit-card payment rows with no category are not marked as transfers (only a category text of "credit card payment"/"transfer" is). A rules pass could do it.
- Re-importing a corrected file (changed amount/description) creates a new row; the old stays.
- OFX/QFX would be a separate provider using the same orchestrator.

## Log
- Worktree started on the initial commit; moved to `work/csv-import` at fe79d58 (fast-forward, nothing lost).
- Built parser, mapper, provider, orchestrator, routes, UI. Fixed during testing: card export "Type" column wrongly treated as debit/credit labels; stale existing-account list after import (router.refresh + fallback id); segmented control stretched.
- Verified: bank 10 new; re-import 0 new / 10 dup; card 11 new; overlap file 2 new / 5 dup; 50,000 rows 2.9 s then 0.6 s re-import.
