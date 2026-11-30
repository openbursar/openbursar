# simplefin-holdings
**Status:** in progress. Branch `work/simplefin-holdings` (from `4339d53`).

## Goal
A. Parse the `holdings` array SimpleFIN returns on some brokerage accounts into `securities` + `holdings` in the SyncBatch.
B. Reorder onboarding: SimpleFIN (banks) + SnapTrade (investments) is the default path; Plaid is the advanced all-in-one; Demo to try it.

## Checklist
- [x] A: `mapHoldings` in `lib/providers/simplefin.ts`, capability `holdings: true`
- [x] A: unit tests `tests/unit/simplefin-holdings.test.ts`, DB test `tests/db/simplefin-holdings.test.ts`, live check in `scripts/test-simplefin.ts`
- [ ] B: setup checklist, Settings order, docs, screenshots

## Sources for holdings field names ([verify] = not confirmed on a real brokerage)
- Public demo, queried live Nov 30 2026 (`https://demo:demo@beta-bridge.simplefin.org/simplefin/accounts`): "Demo Savings" carries `holdings: [{id, created, cost_basis, currency, description, market_value, purchase_price, shares, symbol}]` (all numbers are strings; `created` is unix time). Demo Checking and Empty Account have `holdings: []`.
- https://github.com/afadil/wealthfolio/issues/197: same field list from a sample; notes it is not in the protocol spec and that holdings support is weaker than banking.
- https://www.mintlify.com/we-promise/sure/integrations/simplefin: returned HTTP 410 Gone to our fetch; not read. Raw source of Sure was not reachable (GitHub not enabled for this session).

## Decisions
- Security externalId = `SYMBOL:CUR` (upper-case symbol; currency from the holding, else the account); with no symbol, `desc:` + 24 hex of sha256(lower-cased description|currency). Never the per-lot `id`.
- `cost_basis` and `market_value` are position totals (demo: 550 shares x purchase_price 0.10 = cost_basis 55). Several lots of one security in one account are summed; price = value / quantity.
- Entries with neither shares nor market value, or neither symbol nor description, are skipped.
- Accounts with a non-empty `holdings` array are typed `investment` (already done by `inferType`; it wins over "Savings" in the name, so the demo's savings account becomes an investment account).
- When no account has holdings, `securities`/`holdings` are omitted from the batch: behavior unchanged.
- Security `type` is left null (SimpleFIN gives none).

## [verify]
- Real brokerages: whether `cost_basis` is always a total, whether `shares` can be fractional strings, whether `market_value` is in the holding or account currency.
- Whether an account with holdings but cash shows the cash in `balance` (demo: balance 115,525 vs market value 105,885).
- Net worth: investment account balance is used as-is; holdings value is not added on top.

## Log
- Branch created from 4339d53. Probed demo; implemented A; unit + DB + live tests pass.
