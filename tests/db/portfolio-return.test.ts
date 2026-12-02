// DB tests for portfolioReturnSeries through agent_portfolio_value_daily (runs on both D1 and OB_TEST_DB=node).
import { closeDb, resetData, seedDemo, startDb, T, W, daysAgo } from "../helpers/db";
import { test, describe, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { applyBatch, createConnection } from "../../lib/sync";
import { portfolioHistory } from "../../lib/queries";
import { TWR_LABEL, VALUE_CHANGE_LABEL, portfolioReturnSeries } from "../../lib/portfolio-return";

const near = (a: number, b: number, msg?: string) => assert.ok(Math.abs(a - b) < 0.02, `${msg ?? ""} ${a} vs ${b}`);

before(startDb);
beforeEach(resetData);
after(closeDb);

async function seedDemoLikePortfolio() {
  const plaidConn = await createConnection("plaid", { externalId: "plaid-demo-1", institution: "Demo Vanguard" });
  const snapConn = await createConnection("snaptrade", { externalId: "snap-demo-1", institution: "Demo Fidelity" });

  await applyBatch(
    { id: plaidConn, provider: "plaid" },
    {
      accounts: [{ externalId: "brk", name: "Individual Brokerage", type: "investment", subtype: "brokerage", currency: "USD", current: 1150 }],
      securities: [
        { externalId: "vti", ticker: "VTI", name: "Vanguard Total Stock ETF", type: "etf", currency: "USD" },
        { externalId: "usd", ticker: "CUR:USD", name: "U.S. Dollar", type: "cash", currency: "USD" },
      ],
      holdings: [{ accountExternalId: "brk", securityExternalId: "vti", quantity: 10, price: 115, value: 1150, costBasis: 1000, currency: "USD" }],
      holdingHistory: [
        // Day -10: $1,000
        { accountExternalId: "brk", securityExternalId: "vti", date: daysAgo(10), quantity: 10, price: 100, value: 1000, costBasis: 1000, currency: "USD" },
        // Day -8: +10% market gain -> $1,100
        { accountExternalId: "brk", securityExternalId: "vti", date: daysAgo(8), quantity: 10, price: 110, value: 1100, costBasis: 1000, currency: "USD" },
        // Day -6: -$200 withdrawal -> $900
        { accountExternalId: "brk", securityExternalId: "vti", date: daysAgo(6), quantity: 8.1818, price: 110, value: 900, costBasis: 800, currency: "USD" },
        // Day -3: +$100 dividend (staying in account as cash, NOT a flow -> positive return) + $100 market gain, -$25 fee -> $1,075
        { accountExternalId: "brk", securityExternalId: "vti", date: daysAgo(3), quantity: 8.1818, price: 122.222, value: 1000, costBasis: 800, currency: "USD" },
        { accountExternalId: "brk", securityExternalId: "usd", date: daysAgo(3), quantity: 75, price: 1, value: 75, costBasis: 75, currency: "USD" },
      ],
      investmentTransactions: [
        { externalId: "p-init", accountExternalId: "brk", securityExternalId: "vti", date: daysAgo(10), description: "Initial Buy", type: "buy", subtype: "buy", quantity: 10, price: 100, amount: -1000, currency: "USD" },
        { externalId: "p-wd", accountExternalId: "brk", date: daysAgo(6), description: "ACH Withdrawal", type: "cash", subtype: "withdrawal", amount: -200, currency: "USD" },
        { externalId: "p-div", accountExternalId: "brk", securityExternalId: "vti", date: daysAgo(3), description: "VTI Dividend", type: "cash", subtype: "dividend", amount: 100, currency: "USD" },
        { externalId: "p-fee", accountExternalId: "brk", date: daysAgo(3), description: "Account Fee", type: "fee", subtype: "account fee", amount: -25, currency: "USD" },
      ],
      cursor: { tx: null, invSeeded: true },
    },
    daysAgo(0),
  );

  await applyBatch(
    { id: snapConn, provider: "snaptrade" },
    {
      accounts: [{ externalId: "ira", name: "Roth IRA", type: "investment", subtype: "roth", currency: "USD", current: 1500 }],
      securities: [{ externalId: "vt", ticker: "VT", name: "Vanguard Total World ETF", type: "etf", currency: "USD" }],
      holdings: [{ accountExternalId: "ira", securityExternalId: "vt", quantity: 15, price: 100, value: 1500, costBasis: 1500, currency: "USD" }],
      holdingHistory: [
        // Day -10: $1,000
        { accountExternalId: "ira", securityExternalId: "vt", date: daysAgo(10), quantity: 10, price: 100, value: 1000, costBasis: 1000, currency: "USD" },
        // Day -5: +$500 contribution -> $1,500 (no market move)
        { accountExternalId: "ira", securityExternalId: "vt", date: daysAgo(5), quantity: 15, price: 100, value: 1500, costBasis: 1500, currency: "USD" },
      ],
      investmentTransactions: [
        { externalId: "s-init", accountExternalId: "ira", date: daysAgo(10), description: "Initial Contribution", type: "cash", subtype: "contribution", amount: 1000, currency: "USD" },
        { externalId: "s-contrib", accountExternalId: "ira", date: daysAgo(5), description: "Monthly Contribution", type: "cash", subtype: "contribution", amount: 500, currency: "USD" },
      ],
      cursor: {},
    },
    daysAgo(0),
  );

  const accts = await T`select id, external_id, name from fin_accounts order by external_id`;
  const byExt = Object.fromEntries(accts.map((a) => [String(a.external_id), String(a.id)]));
  return { plaidConn, snapConn, brkId: byExt.brk, iraId: byExt.ira };
}

describe("portfolioReturnSeries (DB)", () => {
  test("computes TWR through agent_portfolio_value_daily with demo-like multi-provider fixtures", async () => {
    await seedDemoLikePortfolio();
    const res = await portfolioReturnSeries({ start_date: daysAgo(10), end_date: daysAgo(1), interval: "day" });

    assert.equal(res.mode, "twr");
    assert.equal(res.label, TWR_LABEL);
    assert.deepEqual(res.excluded, []);
    assert.deepEqual(res.warnings, []);

    // Verify exact Modified Dietz steps across carry-forward snapshot days:
    // day -10: brk=1000, ira=1000 -> total=2000 -> I = 100
    // day -8:  brk=1100, ira=1000 (carried) -> V_prev=2000, V_d=2100, F=0 -> r=+5% -> I = 105
    // day -6:  brk=900,  ira=1000 (carried) -> V_prev=2100, V_d=1900, F=-200 -> r=0% -> I = 105
    // day -5:  brk=900 (carried), ira=1500 -> V_prev=1900, V_d=2400, F=+500 -> r=0% -> I = 105
    // day -3:  brk=1075, ira=1500 (carried) -> V_prev=2400, V_d=2575, F=0 (dividend+fee are return!) -> r=+175/2400 -> I = 105*(1+175/2400) = 112.65625
    assert.equal(res.points[0].value, 100);
    assert.equal(res.points[1].value, 105);
    assert.equal(res.points[2].value, 105);
    assert.equal(res.points[3].value, 105);
    near(res.points[4].value, 112.66);

    // Default interval ("week") produces the same bucket dates as portfolioHistory
    const weekTwr = await portfolioReturnSeries({ start_date: daysAgo(10), end_date: daysAgo(1) });
    const weekHist = await portfolioHistory({ start_date: daysAgo(10), end_date: daysAgo(1) });
    assert.deepEqual(weekTwr.points.map((p) => p.date), weekHist.series.map((s) => s.date));
  });

  test("account added mid-period does not inflate TWR", async () => {
    const { brkId } = await seedDemoLikePortfolio();
    // Add a third Plaid account on day -5 with $10,000 opening balance and no earlier snapshots
    const conn3 = await createConnection("plaid", { externalId: "plaid-new", institution: "New Broker" });
    await applyBatch(
      { id: conn3, provider: "plaid" },
      {
        accounts: [{ externalId: "new-brk", name: "New Brokerage", type: "investment", currency: "USD", current: 10000 }],
        securities: [{ externalId: "voo", ticker: "VOO", name: "Vanguard S&P 500 ETF", type: "etf", currency: "USD" }],
        holdingHistory: [
          { accountExternalId: "new-brk", securityExternalId: "voo", date: daysAgo(5), quantity: 20, price: 500, value: 10000, costBasis: 10000, currency: "USD" },
        ],
        investmentTransactions: [
          { externalId: "new-open", accountExternalId: "new-brk", date: daysAgo(5), description: "Open", type: "cash", subtype: "deposit", amount: 10000, currency: "USD" },
        ],
        cursor: {},
      },
      daysAgo(0),
    );

    const res = await portfolioReturnSeries({ start_date: daysAgo(10), end_date: daysAgo(1), interval: "day" });
    assert.equal(res.mode, "twr");
    // Adding $10,000 account on day -5 must NOT jump the index; day -5 stays 105 and day -3 grows by 175 / (2400 + 10000)
    const pt5 = res.points.find((p) => p.date === daysAgo(5))!;
    const pt3 = res.points.find((p) => p.date === daysAgo(3))!;
    assert.equal(pt5.value, 105);
    near(pt3.value, 105 * (1 + 175 / 12400));

    // And account_id filter isolates brk cleanly
    const brkOnly = await portfolioReturnSeries({ start_date: daysAgo(10), end_date: daysAgo(1), interval: "day", account_id: brkId });
    assert.equal(brkOnly.mode, "twr");
    near(brkOnly.points.at(-1)!.value, 110 * (1 + 175 / 900));
  });

  test("coverage: SimpleFIN account downgrades portfolio to value_change, while account_id on Plaid keeps twr", async () => {
    const { brkId } = await seedDemoLikePortfolio();
    const sfConn = await createConnection("simplefin", { externalId: "sf-1", institution: "SimpleFIN" });
    await applyBatch(
      { id: sfConn, provider: "simplefin" },
      {
        accounts: [{ externalId: "sf-401k", name: "SimpleFIN 401k", type: "investment", currency: "USD", current: 5000 }],
        securities: [{ externalId: "SPY:USD", ticker: "SPY", name: "SPDR S&P 500", type: null, currency: "USD" }],
        holdingHistory: [
          { accountExternalId: "sf-401k", securityExternalId: "SPY:USD", date: daysAgo(10), quantity: 10, price: 500, value: 5000, currency: "USD" },
        ],
        cursor: {},
      },
      daysAgo(0),
    );

    const all = await portfolioReturnSeries({ start_date: daysAgo(10), end_date: daysAgo(1), interval: "day" });
    assert.equal(all.mode, "value_change");
    assert.equal(all.label, VALUE_CHANGE_LABEL);
    assert.equal(all.excluded.length, 1);
    assert.equal(all.excluded[0].account, "SimpleFIN 401k");
    assert.equal(all.excluded[0].reason, "no activity feed");

    const single = await portfolioReturnSeries({ start_date: daysAgo(10), end_date: daysAgo(1), interval: "day", account_id: brkId });
    assert.equal(single.mode, "twr");
    assert.deepEqual(single.excluded, []);
  });

  test("coverage: activity starting after range start downgrades to value_change", async () => {
    const { brkId } = await seedDemoLikePortfolio();
    // Delete the initial transaction on day -10 so brk's earliest tx is day -6 > start_date (day -10)
    await W`delete from fin_investment_transactions where account_id = ${brkId} and date = ${daysAgo(10)}`;

    const res = await portfolioReturnSeries({ start_date: daysAgo(10), end_date: daysAgo(1), interval: "day" });
    assert.equal(res.mode, "value_change");
    assert.deepEqual(res.excluded, [{ account_id: brkId, account: "Individual Brokerage", reason: `activity history starts ${daysAgo(6)}` }]);
  });

  test("currency exclusion and hidden accounts", async () => {
    const { plaidConn } = await seedDemoLikePortfolio();
    await applyBatch(
      { id: plaidConn, provider: "plaid" },
      {
        accounts: [{ externalId: "eur-brk", name: "Euro Brokerage", type: "investment", currency: "EUR", current: 5000 }],
        securities: [{ externalId: "vti", ticker: "VTI", name: "Vanguard Total Stock ETF", type: "etf", currency: "USD" }],
        holdingHistory: [
          { accountExternalId: "eur-brk", securityExternalId: "vti", date: daysAgo(10), quantity: 50, price: 100, value: 5000, currency: "EUR" },
        ],
        cursor: {},
      },
      daysAgo(0),
    );

    const res = await portfolioReturnSeries({ start_date: daysAgo(10), end_date: daysAgo(1), interval: "day" });
    assert.equal(res.mode, "twr");
    assert.equal(res.excluded.length, 1);
    assert.equal(res.excluded[0].account, "Euro Brokerage");
    assert.equal(res.excluded[0].reason, "currency");

    // Flipping base_currency to EUR flips which accounts count
    await W`insert into fin_settings (key, value) values ('base_currency', '"EUR"')`;
    const eurRes = await portfolioReturnSeries({ start_date: daysAgo(10), end_date: daysAgo(1), interval: "day" });
    // Euro Brokerage has no investment transactions -> value_change with EUR account failing activity feed and USD accounts excluded by currency
    assert.ok(eurRes.excluded.some((e) => e.account === "Individual Brokerage" && e.reason === "currency"));
    assert.ok(eurRes.excluded.some((e) => e.account === "Roth IRA" && e.reason === "currency"));
    assert.ok(eurRes.excluded.some((e) => e.account === "Euro Brokerage" && e.reason === "no activity feed"));

    // Hidden accounts do not appear in points or excluded
    await W`delete from fin_settings where key = 'base_currency'`;
    await W`update fin_accounts set hidden = 1 where external_id = 'eur-brk'`;
    const afterHide = await portfolioReturnSeries({ start_date: daysAgo(10), end_date: daysAgo(1), interval: "day" });
    assert.equal(afterHide.mode, "twr");
    assert.deepEqual(afterHide.excluded, []);
  });

  test("cash transfer stays twr while non-cash in-kind transfer downgrades to value_change with warning", async () => {
    const { plaidConn, brkId, iraId } = await seedDemoLikePortfolio();

    // Cash transfer between brk and ira (null security_id / cash security) stays TWR
    const [usdSec] = await T`select id from fin_securities where provider = 'plaid' and external_id = 'usd'`;
    await W`
      insert into fin_investment_transactions (connection_id, external_id, account_id, security_id, date, description, type, subtype, amount_cents, currency)
      values
        (${plaidConn}, 'xfer-out', ${brkId}, ${usdSec.id}, ${daysAgo(4)}, 'Cash transfer out', 'transfer', 'transfer', 0, 'USD'),
        (${plaidConn}, 'xfer-in',  ${iraId}, null,         ${daysAgo(4)}, 'Cash transfer in',  'transfer', 'transfer', 0, 'USD')`;

    const cashXfer = await portfolioReturnSeries({ start_date: daysAgo(10), end_date: daysAgo(1), interval: "day" });
    assert.equal(cashXfer.mode, "twr");

    // In-kind transfer of ETF security downgrades to value_change with warning
    const [vtiSec] = await T`select id from fin_securities where provider = 'plaid' and external_id = 'vti'`;
    await W`
      insert into fin_investment_transactions (connection_id, external_id, account_id, security_id, date, description, type, subtype, amount_cents, currency)
      values (${plaidConn}, 'inkind-1', ${brkId}, ${vtiSec.id}, ${daysAgo(4)}, 'ACATS transfer VTI', 'transfer', 'transfer', 0, 'USD')`;

    const inKind = await portfolioReturnSeries({ start_date: daysAgo(10), end_date: daysAgo(1), interval: "day" });
    assert.equal(inKind.mode, "value_change");
    assert.equal(inKind.label, VALUE_CHANGE_LABEL);
    assert.deepEqual(inKind.excluded, [{ account_id: brkId, account: "Individual Brokerage", reason: `in-kind transfer on ${daysAgo(4)}` }]);
    assert.equal(inKind.warnings.length, 1);
    assert.match(inKind.warnings[0], /in-kind transfer/i);
  });

  test("real seedDemo() produces TWR (not value_change) across full demo history", async () => {
    await seedDemo();
    const hist = await portfolioHistory({ interval: "day" });
    assert.ok(hist.series.length > 0);
    const start_date = String(hist.series[0].date);
    const end_date = String(hist.series.at(-1)!.date);

    const res = await portfolioReturnSeries({ start_date, end_date, interval: "day" });
    assert.equal(res.mode, "twr");
    assert.equal(res.label, TWR_LABEL);
    assert.deepEqual(res.excluded, []);
    assert.deepEqual(res.warnings, []);
    assert.equal(res.points.length, hist.series.length);
    assert.equal(res.points[0].value, 100);

    const firstVal = Number(hist.series[0].value);
    const lastVal = Number(hist.series.at(-1)!.value);
    const naiveValueChange = (lastVal / firstVal) * 100;
    assert.ok(
      res.points.at(-1)!.value < naiveValueChange,
      `expected TWR (${res.points.at(-1)!.value}) < naive value-change (${naiveValueChange})`,
    );
  });
});
