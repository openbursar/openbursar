# simplefin
**Status:** done, ready for review. Branch `work/simplefin` (based on `fe79d58`, not on the empty initial commit; see Log).

## Goal
A `simplefin` provider (setup token -> access URL -> accounts/transactions) behind the existing Provider interface, with a small connect UI, docs and tests. Providers never touch the DB.

## Checklist
- [x] `lib/providers/simplefin.ts`, registered in `lib/providers/index.ts`
- [x] `components/simplefin-connect.tsx` (posts to `/api/connect/simplefin/complete`, `router.refresh()` on success)
- [x] Settings: SimpleFIN subsection under Plaid, provider label "SimpleFIN" in Accounts list
- [x] Setup checklist: one line offering SimpleFIN; aside shows "SimpleFIN" when that is the connected source
- [x] `docs/simplefin.md`, README provider row
- [x] `scripts/test-simplefin.ts` (mocked end-to-end through `syncAll`, plus `--live` against the public demo)
- [x] `npx tsc --noEmit`, `npx next build` pass

## Spec facts (verified Nov 2026)
- Amount: positive = deposit, negative = withdrawal. Already our convention; no flip for transactions.
- The live Bridge speaks protocol **v1** (`/info` -> `{"versions":["1.0"]}`): `errors` is a string array, accounts carry `org`. The published spec is v2 draft (`errlist`, `connections`, `conn_id`). The provider parses both and sends no `version` param.
- History: requests over 90 days are capped with a notice. Over 45 days draws "recommended range ... may be capped in the future". Without `start-date` only yesterday onward is returned. `pending=1` is supported (pending `posted` may be 0). `balances-only`/`account` filters are v2 only; not used.
- Transaction ids are unique only within an account (the demo reuses them), so externalId = `${accountId}:${txId}`.
- Price: $1.50/month or $15/year (beta-bridge.simplefin.org). Rate limit: not published; not verified.
- Demo: the documented demo token claims now return 403 on the beta bridge ("already claimed?"), and `bridge.simplefin.org` 302s to beta-bridge. The demo access URL `https://demo:demo@beta-bridge.simplefin.org/simplefin` works and is what `--live` uses.
- Extra v1 fields seen: tx `payee`, `memo`, `mcc`; account `holdings`, `org`.

## Decisions
- **Credit/loan sign:** the core stores credit/loan balances as positive-owed (Plaid convention; `agent.accounts` negates them). SimpleFIN reports owed as negative, so `current` is flipped for accounts typed credit/loan. `available` is passed through unchanged.
- **Type heuristic** (`inferType`): name first (debit -> depository; card/visa/etc -> credit; mortgage/loan -> loan; IRA/brokerage/holdings present -> investment; checking/savings -> depository), then negative balance -> credit, else depository. Name wins over balance so an overdrawn "Checking" isn't a credit card.
- **Fetch windows:** first sync backfills 89 days in windows of 44 days (start-date/end-date), to stay under the 45-day recommendation and 90-day cap; costs 3 requests once. Later syncs: one request from `lastStart - 7 days`.
- **Cursor** `{ lastStart, pending }`: `lastStart` = unix time the sync ran. `pending` = `{id,date}` of pending rows seen. Pending rows often reappear under a new id once posted, so previously pending ids absent from the next response are returned in `removeExternalIds`, only if that sync had no warnings (a failed account looks like a missing one) and the row is inside the fetched window.
- **externalId** = first 32 hex of sha256(`host|username`) of the access URL. **Institution** = "SimpleFIN" (a name lookup would cost an extra request; the org name is kept as `official_name` when several accounts exist).
- **Warnings**: `errlist[].msg` and `errors[]` surface as warnings, control chars stripped, capped at 300 chars. "Date range exceeds..." notices are dropped (informational, and we trigger them on purpose).
- **needs_reauth**: HTTP 401/403 on the access URL throws `ProviderError(needsReauth)`; `con.auth`/`gen.auth` codes (v2) or auth-sounding messages (v1) return the batch with `status: "needs_reauth"` so data still applies. 402 and 429 are plain errors.
- **SSRF/safety:** the setup token is user input and the server POSTs to it, so claim and access URLs must be https and not localhost/private/link-local hosts. Redirects on claim are followed manually (a 302 would turn the POST into a GET), https only, 3 hops. fetch can't take credentials in the URL, so they go in an Authorization header. Access-URL GETs refuse redirects.
- `disconnect` is a no-op (nothing to revoke); docs tell the user to also disable the app on the Bridge.
- No `configSchema`. Holdings capability false: holdings returned by the demo are left in `raw` only.

## Open questions / issues
- Reconnecting with a fresh token yields a new username, hence a new connection and duplicate accounts and transactions until the old one is removed. A merge/relink flow would fix it.
- The Settings "Reconnect" button is Plaid-only; for SimpleFIN the row shows the error text (it tells the user to paste a new token in Data sources). Not changed to keep edits small.
- The institution name is a constant "SimpleFIN"; multi-bank access URLs show all accounts under one connection.
- Settings copy states "$15/year" and "about 90 days"; update if the Bridge changes.
- Rate limiting is unknown. Not verified against the real Bridge with a real token (no personal account used).
- Account type is a guess; there is no override UI.
- The brief said `agent.transactions`; rows live in `fin.transactions` (`agent.*` are views).

## Log
- Worktree was created from the initial commit (README only); the project lives on `claude/awesome-gates-qw6l8g` (`fe79d58`). Created `work/simplefin` from `fe79d58`. No other branch touched.
- Fetched the spec; discovered the live Bridge is v1 and caps/notices on range; probed the demo.
- Wrote provider, registered, wrote mocked + live test (all passing), UI, docs.
- `tsc --noEmit` and `next build` clean.
