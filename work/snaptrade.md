# snaptrade
**Status:** done, ready for review. Branch `work/snaptrade` (based on `4339d53`).

## Goal
A `snaptrade` provider (free SnapTrade Personal API key) that syncs brokerage accounts, holdings/securities/cash and investment activity into the SyncBatch, with a small connect form, docs and tests. Pairs with SimpleFIN (banks). Providers never touch the DB.

## Checklist
- [x] `lib/providers/snaptrade.ts`, registered last in `PROVIDERS` (others not reordered)
- [x] `components/snaptrade-connect.tsx` (POST `/api/connect/snaptrade/complete`, inline error, `router.refresh()`)
- [x] Settings: "SnapTrade (investments)" subsection right after SimpleFIN; `snaptrade: "SnapTrade"` label. `components/setup.tsx` untouched.
- [x] `docs/snaptrade.md`
- [x] Tests: `tests/unit/snaptrade.test.ts` (signing fixtures, mapping, errors), `tests/db/snaptrade.test.ts` (fake-fetch `syncAll` end to end + queries), helper `tests/helpers/fake-snaptrade.ts` (verifies every request signature independently)
- [x] `npx tsc --noEmit`, `npx next build`, full `npm test` pass
- [ ] Not done: README provider row (left alone to avoid conflicts with the parallel setup/README work)

## Facts verified from the docs (fetched Nov 30 2026)
- Personal vs Commercial: Personal is free for own accounts, key identifies the user, "don't call Register user", brokerages are linked by the user in the SnapTrade dashboard. https://docs.snaptrade.com/docs/personal-vs-commercial , https://snaptrade.com/personal (free, no card, up to 20 brokerage connections)
- Personal API key: Client ID + Consumer key from the dashboard API Key page (2FA required); "omit `userId` and `userSecret` on account-data operations"; flow = `listAllUserAccounts` then per-account positions. https://docs.snaptrade.com/docs/personal-api-key.md
- Signing: query has `clientId` + Unix `timestamp`; header `Signature` = base64(HMAC-SHA256(consumerKey, canonical JSON of `{content, path, query}`)); keys sorted at every level, no whitespace; `content` null for GET; `path` without query string; `query` = raw query string exactly as sent, extra params included. Base URL `https://api.snaptrade.com`. https://docs.snaptrade.com/docs/request-signatures.md (the page gives the canonical string for its `/symbols` example but no expected signature and no timestamp tolerance; our fixtures were computed independently with python hmac and openssl).
- OpenAPI spec https://docs.snaptrade.com/openapi.yaml (security: `Signature` header, `clientId` and `timestamp` query):
  - `GET /accounts/all` -> `{results: [ConnectionAccount]}`, discriminated by `kind` (investment, deposit, line_of_credit, annuity, mortgage). InvestmentAccount: `id`, `display_name`, `masked_account_number`, `raw_type`, `status` (open/closed/archived/unavailable), `is_paper`, `net_value {amount, currency}` ("total market value", cached daily on this endpoint).
  - `GET /accounts/{id}/positions/all` -> `{results: [{instrument{kind,id,symbol,...}, units, price, cost_basis, currency, cash_equivalent}], data_freshness.as_of}`. Positions "exclude cash". `cost_basis` is "book price or average purchase price" (per unit; per share for options). Instrument kinds: stock, preferred_stock, adr, etf, mutualfund, cef, bond, other, crypto, option, future, future_option, cfd, tokenized_asset, cash.
  - `GET /accounts/{id}/balances` -> `[{currency{code}, cash, buying_power}]`; money market funds are inside `cash` and also listed as positions with `cash_equivalent: true`.
  - `GET /accounts/{id}/transactions` (replaces the deprecated activities endpoint) -> `{data: [Activity], pagination{offset,limit,total}}`; params `startDate`, `endDate`, `type`, `offset`, `limit` (max 1000); "defaults to the earliest available transaction". Activity: `transaction_id` (nullable), `type`, `date` (date-time UTC), `description`, `instrument` (nullable), `priced_in`, `amount`, `price`, `units`, `fee`, `fx_rate`. "If amount is positive it represents gaining cash... a BUY has positive units and negative amount" (https://docs.snaptrade.com/docs/account-data.md), the same sign convention as ours, so no flip (Plaid needs one).
  - `DELETE /connection/{id}` removes the brokerage connection and its data from SnapTrade (async). No endpoint revokes an API key.
- Rate limiting https://docs.snaptrade.com/docs/ratelimiting.md : 250 req/min per client; Personal keys also 10 req/min per account (positions, balances, details, activities share one bucket); 429 body `{"detail":"Request was throttled. Expected available in 7 seconds.", ...}`.
- Syncing https://docs.snaptrade.com/docs/syncing.md : transactions are cached, updated once a day, delayed one day. 401 example `{"default_detail":"Unable to verify signature sent","default_code":1076}`; 402 = connection disabled (code 3003).

## Decisions (with reasons)
- **Auth/connect:** `connect: {kind: "token"}`, payload `{client_id, consumer_key}`. `complete()` makes a real signed `GET /accounts/all`. Secret = JSON `{clientId, consumerKey}` (core encrypts). externalId = sha256(`snaptrade|clientId`) first 32 hex, so re-pasting a rotated Consumer key for the same Client ID updates the same connection (relink works, no duplicates). The key is not part of the id.
- **No SSRF surface:** the base URL is a constant `https://api.snaptrade.com`; `fetch` with `redirect: "error"`, 30 s timeout. Account ids are validated against `^[\w-]+$` and percent-encoded before going into a path.
- **Signing correctness:** the signed query string is built once with an RFC 3986 encoder (also escaping `!'()*`) and that same string is put in the URL, so the bytes signed equal the bytes sent. Params are signed in the order sent. The test fake re-verifies every request with its own HMAC.
- **Which accounts:** only `kind: "investment"`, skipping `is_paper` and closed/archived. Deposit/credit/mortgage accounts from a brokerage are not synced (banks are SimpleFIN's job; their schemas were not mapped).
- **Account balance** = `net_value.amount` (SnapTrade's total), falling back to positions+cash if null. If positions+cash disagree with it by more than max($5, 1%) in a single-currency account, a warning is added (so a silently incomplete feed is visible).
- **Cash** as `CUR:<code>` holdings per balance currency (type `cash`, price 1, cost basis = value, like demo.ts), after subtracting `cash_equivalent` positions to avoid double counting money market funds. Negative cash (margin debt) is kept as a negative cash position.
- **Cost basis:** SnapTrade's is per unit; OpenBursar stores totals, so `cost_basis x units (x multiplier for options)`. Option value = `units x price x multiplier` (default 100 when the instrument has no multiplier). Other derivatives use multiplier 1.
- **Security ids:** `instrument.id` (SnapTrade's stable UUID); cash `CUR:XXX`. Ticker = `instrument.symbol`. No name field exists on instruments, so name = ticker (options get "UNDERLYING date strike TYPE").
- **Types:** stock/preferred/adr/cef -> equity; etf; mutualfund -> mutual fund; bond -> fixed income; crypto -> cryptocurrency; option/future/future_option/cfd -> derivative; other/tokenized_asset -> other.
- **Activity types** (Plaid-style): BUY*/REI -> buy; SELL* -> sell; DIVIDEND/STOCK_DIVIDEND/SUBSTITUTE_DIVIDEND/CAPITAL_GAINS_* /INTEREST/CONTRIBUTION/WITHDRAWAL -> cash + subtype; FEE/TAX -> fee; TRANSFER -> transfer; SPLIT/OPTION* -> other; unknown -> other with the lowercased raw type as subtype. Amount passes through unchanged; `fees` = abs(fee); zero units -> null quantity; date = UTC date of `date`.
- **Activity ids:** `${accountId}:${transaction_id}`; when `transaction_id` is null, `${accountId}:h<hash of fields>` with an occurrence counter so identical rows stay distinct but re-syncs are idempotent.
- **History:** first sync per account sends no `startDate` (SnapTrade returns the earliest it has; depth is brokerage dependent). Later: `startDate = lastSuccess - 7 days`. Cursor `{activity: {accountId: "YYYY-MM-DD"}}` (small: one date per account). A failed activity fetch keeps the old date; a newly appearing account gets its full history.
- **Errors:** 401 -> `ProviderError(AUTH, needsReauth)` with a hint about the API Key page (and the server clock). 429 -> plain `RATE_LIMIT` error including SnapTrade's own "available in N seconds" text; no automatic retry/sleep (the daily cron retries, and sleeping in a serverless function is wasteful). 402 (disabled connection) -> per-account warning, batch `status: "needs_reauth"`, text says to reconnect in the SnapTrade dashboard. Any other per-account failure -> warning. If an account's positions or balances failed, that account is left out of the batch entirely so the core does not overwrite today's holdings with a partial picture (its older data stays). An empty account list gives a "link a brokerage in SnapTrade" warning.
- **disconnect = no-op:** the only delete endpoint (`DELETE /connection/{id}`) would destroy the user's brokerage links on SnapTrade, and there is no key-revocation call. Docs tell the user to delete/rotate the key in the dashboard.
- **No config / webhooks:** no `configSchema` (the credentials are per connection, like SimpleFIN's token); `webhooks: false`. Capabilities: `transactions: false, holdings: true`, no `historyDays` (brokerage dependent).
- Secrets are never logged and never appear in error messages (tests assert this for complete(), sync() and the stored sync results).

## [verify] items (need a real Personal key; nothing here could be run against SnapTrade)
- [verify] A Personal key accepts `GET /accounts/all` and `GET /accounts/{id}/transactions` without `userId`/`userSecret`, even though the OpenAPI spec marks both query params `required: true` (docs say to omit them for Personal keys; `/accounts/all` is the call the Personal guide names).
- [verify] `/accounts/{id}/transactions` is available to Personal keys (it is documented as the replacement for the deprecated activities endpoint; we do not fall back to the old one).
- [verify] Timestamp tolerance (not documented). We use the current time in seconds.
- [verify] `cost_basis` is per unit for every instrument kind (docs: "book price or average purchase price", "for options, this is per-share").
- [verify] Whether `net_value` equals positions + cash for margin accounts, and for multi-currency accounts.
- [verify] Option `multiplier` is present on option instruments (we default to 100); futures/CFD value uses multiplier 1 (probably not right for futures).
- [verify] Whether `price` for cash-equivalent/money-market positions is 1 and `cash` includes them in all brokerages (we subtract `units x price`).
- [verify] Semantics of `fee` (positive? included in `amount`?). We store `abs(fee)` and pass `amount` through.
- [verify] How REI (dividend reinvestment) rows look (we map to buy/"dividend reinvestment", taking SnapTrade's amount/units as given).
- [verify] Instruments have no `name`; confirm no richer name is available (e.g. `figi_instrument`, or a symbol lookup endpoint worth calling).
- [verify] The `status` values of an account whose connection is disabled (we only skip `closed`/`archived`).
- [verify] That `/accounts/all` includes accounts from every brokerage connection of a Personal user in one call (docs: "across all connections").

## Open questions / follow-ups
- Settings has no "Reconnect" button for SnapTrade `needs_reauth` (shows the error text; the form accepts new credentials). Same as SimpleFIN.
- Non-investment accounts (deposit, line of credit, mortgage, annuity) from brokerages are ignored. Could be mapped if wanted.
- Rate limit auto-retry with a short wait is not implemented.
- README provider row and the setup wizard checklist (`components/setup.tsx`, other agent) do not mention SnapTrade yet.

## Log
- Nov 30: branch from `4339d53`. Read provider contract, SimpleFIN, Plaid, sync core. Fetched SnapTrade docs and the OpenAPI spec (the newer `kind`-discriminated schemas; `/accounts/all`, `/positions/all`, `/transactions`).
- Wrote provider, connect form, settings subsection, docs, unit + DB tests (fake fetch that independently verifies the signature).
- Results: unit 33/33, DB `snaptrade.test.ts` 8/8; full `npm test`: 239 tests, 238 pass, 0 fail, 1 todo (pre-existing `queries.test.ts` currency/hidden-account todo). `npx tsc --noEmit` and `npx next build` pass.
