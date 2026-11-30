// SimpleFIN holdings mapping (no network, no database).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { inferType, mapHoldings, type SfAccount } from "../../lib/providers/simplefin";

const acct = (o: Partial<SfAccount> = {}): SfAccount => ({ id: "acc1", name: "Brokerage", currency: "USD", balance: "1000", ...o });
// Field names as returned by the public demo (beta-bridge.simplefin.org, demo:demo).
const aapl = { id: "lot-1", created: 345427200, cost_basis: "55.00", currency: "USD", description: "Shares of Apple", market_value: "105884.8", purchase_price: "0.10", shares: "550.0", symbol: "AAPL" };

describe("mapHoldings", () => {
  test("returns undefined when no account has holdings", () => {
    assert.equal(mapHoldings([acct(), acct({ id: "b", holdings: [] })]), undefined);
  });

  test("maps symbol, name, shares, market value, cost basis, currency", () => {
    const r = mapHoldings([acct({ holdings: [aapl] })])!;
    assert.deepEqual(r.securities, [{ externalId: "AAPL:USD", ticker: "AAPL", name: "Shares of Apple", type: null, currency: "USD" }]);
    assert.equal(r.holdings.length, 1);
    const h = r.holdings[0];
    assert.equal(h.accountExternalId, "acc1");
    assert.equal(h.securityExternalId, "AAPL:USD");
    assert.equal(h.quantity, 550);
    assert.equal(h.value, 105884.8);
    assert.equal(h.costBasis, 55);
    assert.equal(h.currency, "USD");
    assert.ok(Math.abs(h.price! - 105884.8 / 550) < 1e-9);
  });

  test("security id is stable across lot ids and normalizes the symbol case", () => {
    const a = mapHoldings([acct({ holdings: [{ ...aapl, id: "x1" }] })])!;
    const b = mapHoldings([acct({ holdings: [{ ...aapl, id: "x2", symbol: "aapl" }] })])!;
    assert.equal(a.securities[0].externalId, b.securities[0].externalId);
  });

  test("falls back to the account currency, and to a description hash without a symbol", () => {
    const r = mapHoldings([acct({ currency: "CAD", holdings: [{ description: "Acme Fund Class A", shares: "3", market_value: "30" }] })])!;
    assert.match(r.securities[0].externalId, /^desc:[0-9a-f]{24}$/);
    assert.equal(r.securities[0].ticker, null);
    assert.equal(r.securities[0].name, "Acme Fund Class A");
    assert.equal(r.securities[0].currency, "CAD");
    const again = mapHoldings([acct({ currency: "CAD", holdings: [{ description: "acme fund class a", shares: 3, market_value: 30 }] })])!;
    assert.equal(again.securities[0].externalId, r.securities[0].externalId);
  });

  test("sums lots of the same security in one account; keeps separate accounts apart", () => {
    const r = mapHoldings([
      acct({ holdings: [{ ...aapl, shares: "10", market_value: "100", cost_basis: "40" }, { ...aapl, id: "lot-2", shares: "5", market_value: "60", cost_basis: "20" }] }),
      acct({ id: "acc2", holdings: [{ ...aapl, shares: "1", market_value: "10", cost_basis: "5" }] }),
    ])!;
    assert.equal(r.securities.length, 1);
    assert.equal(r.holdings.length, 2);
    const h1 = r.holdings.find((h) => h.accountExternalId === "acc1")!;
    assert.deepEqual([h1.quantity, h1.value, h1.costBasis, h1.price], [15, 160, 60, 160 / 15]);
  });

  test("skips entries with nothing usable; tolerates missing cost basis and junk numbers", () => {
    const r = mapHoldings([acct({ holdings: [{}, { symbol: "ZZZ" }, { symbol: "VTI", shares: "2", market_value: "n/a" }] })])!;
    assert.equal(r.holdings.length, 1);
    assert.equal(r.holdings[0].quantity, 2);
    assert.equal(r.holdings[0].value, null);
    assert.equal(r.holdings[0].costBasis, null);
    assert.equal(r.holdings[0].price, null);
  });

  test("accounts with holdings are typed investment, even when named Savings", () => {
    assert.equal(inferType("SimpleFIN Savings", 100, true).type, "investment");
    assert.equal(inferType("SimpleFIN Savings", 100, false).type, "depository");
  });
});
