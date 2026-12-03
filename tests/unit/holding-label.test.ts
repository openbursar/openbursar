import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { holdingLabel, currencyName } from "../../src/ui/ui";

describe("holdingLabel", () => {
  test("CUR:USD is CASH, U.S. dollar", () => {
    assert.deepEqual(holdingLabel({ ticker: "CUR:USD", security: "U.S. Dollar", security_type: "cash" }), { ticker: "CASH", name: "U.S. dollar", cash: true });
  });
  test("other currencies use the currency name, case-insensitively", () => {
    assert.deepEqual(holdingLabel({ ticker: "CUR:cad", security: "Canadian Dollar" }), { ticker: "CASH", name: "Canadian dollar", cash: true });
    assert.equal(currencyName("EUR"), "Euro");
    assert.equal(currencyName("GBP"), "British pound");
  });
  test("ordinary tickers are untouched", () => {
    assert.deepEqual(holdingLabel({ ticker: "VTI", security: "Vanguard Total Market", security_type: "etf" }), { ticker: "VTI", name: "Vanguard Total Market", cash: false });
  });
});
