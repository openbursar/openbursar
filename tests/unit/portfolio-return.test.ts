// Unit tests for portfolio time-weighted return (TWR) classification and computation (no database).
import { applyTestEnv } from "../env.mjs";
applyTestEnv();

import { test, describe, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { InvestmentTransactionSubtype, InvestmentTransactionType } from "plaid/legacy";
import { plaidProvider } from "../../lib/providers/plaid";
import { activityIn } from "../../lib/providers/snaptrade";
import { demoProvider } from "../../lib/providers/demo";
import {
  ACTIVITY_CLASSIFICATION,
  TWR_LABEL,
  VALUE_CHANGE_LABEL,
  classifyActivity,
  computePortfolioReturnSeries,
  type PortfolioAccountMeta,
  type PortfolioActivityRow,
  type PortfolioSnapshotRow,
} from "../../lib/portfolio-return";

const near = (a: number, b: number, msg?: string) => assert.ok(Math.abs(a - b) < 0.011, `${msg ?? ""} ${a} vs ${b}`);

let server: Server | undefined;
const prevPlaidBaseUrl = process.env.PLAID_BASE_URL;
afterEach(async () => {
  if (server) {
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = undefined;
  }
  if (prevPlaidBaseUrl === undefined) delete process.env.PLAID_BASE_URL;
  else process.env.PLAID_BASE_URL = prevPlaidBaseUrl;
});

async function startPlaidStub(invTransactions: unknown[]): Promise<string> {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/transactions/sync") {
        res.end(JSON.stringify({ added: [], modified: [], removed: [], next_cursor: "c1", has_more: false }));
      } else if (req.url === "/accounts/get") {
        res.end(JSON.stringify({
          accounts: [{
            account_id: "plaid-brk",
            name: "Plaid Brokerage",
            official_name: null,
            mask: "1234",
            type: "investment",
            subtype: "brokerage",
            balances: { current: 1300, available: null, limit: null, iso_currency_code: "USD", unofficial_currency_code: null },
          }],
        }));
      } else if (req.url === "/investments/holdings/get") {
        res.end(JSON.stringify({ accounts: [], securities: [], holdings: [] }));
      } else if (req.url === "/investments/transactions/get") {
        res.end(JSON.stringify({
          accounts: [],
          securities: [],
          investment_transactions: invTransactions,
          total_investment_transactions: invTransactions.length,
        }));
      } else if (req.url === "/transactions/recurring/get") {
        res.end(JSON.stringify({ outflow_streams: [], inflow_streams: [] }));
      } else {
        res.statusCode = 404;
        res.end(JSON.stringify({ error_code: "NOT_FOUND" }));
      }
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("unexpected server address");
  return `http://127.0.0.1:${addr.port}`;
}

describe("sign convention through real provider mappers (Condition 1)", () => {
  test("Plaid deposit (-500 raw -> +500), Plaid withdrawal (+200 raw -> -200), SnapTrade CONTRIBUTION (+1000 -> +1000), and SnapTrade WITHDRAWAL (-300 -> -300) keep TWR flat on cash flows", async () => {
    const baseUrl = await startPlaidStub([
      {
        investment_transaction_id: "p-dep",
        account_id: "plaid-brk",
        security_id: null,
        date: "2026-01-02",
        name: "ACH Deposit",
        type: "cash",
        subtype: "deposit",
        quantity: 0,
        price: 0,
        amount: -500, // Plaid raw: negative = cash INTO account
        fees: 0,
        iso_currency_code: "USD",
        unofficial_currency_code: null,
      },
      {
        investment_transaction_id: "p-wd",
        account_id: "plaid-brk",
        security_id: null,
        date: "2026-01-03",
        name: "ACH Withdrawal",
        type: "cash",
        subtype: "withdrawal",
        quantity: 0,
        price: 0,
        amount: 200, // Plaid raw: positive = cash OUT of account
        fees: 0,
        iso_currency_code: "USD",
        unofficial_currency_code: null,
      },
    ]);
    process.env.PLAID_BASE_URL = baseUrl;

    const plaidBatch = await plaidProvider.sync(
      { config: { clientId: "test-client-sign-1", secret: "test-secret-sign-1", env: "sandbox" }, today: "2026-01-05", baseUrl: "" },
      { externalId: "item-1", secret: "access-sandbox-1", cursor: null },
    );

    const plaidRows = plaidBatch.investmentTransactions!;
    assert.equal(plaidRows.length, 2);
    assert.equal(plaidRows[0].amount, 500, "Plaid deposit stored positive (+500)");
    assert.equal(plaidRows[1].amount, -200, "Plaid withdrawal stored negative (-200)");

    const snapMapped = activityIn(
      "snap-ira",
      { transaction_id: "st-contrib", type: "CONTRIBUTION", date: "2026-01-04", description: "Contribution", amount: 1000 },
      new Map(),
    )!;
    assert.equal(snapMapped.tx.type, "cash");
    assert.equal(snapMapped.tx.subtype, "contribution");
    assert.equal(snapMapped.tx.amount, 1000, "SnapTrade CONTRIBUTION stored positive (+1000)");

    const snapWd = activityIn(
      "snap-ira",
      { transaction_id: "st-wd", type: "WITHDRAWAL", date: "2026-01-05", description: "Withdrawal", amount: -300 },
      new Map(),
    )!;
    assert.equal(snapWd.tx.type, "cash");
    assert.equal(snapWd.tx.subtype, "withdrawal");
    assert.equal(snapWd.tx.amount, -300, "SnapTrade WITHDRAWAL stored negative (-300)");

    const accounts: PortfolioAccountMeta[] = [
      { account_id: "plaid-brk", account: "Plaid Brokerage", currency: "USD", provider: "plaid", earliest_tx_date: "2026-01-01" },
      { account_id: "snap-ira", account: "SnapTrade IRA", currency: "USD", provider: "snaptrade", earliest_tx_date: "2026-01-01" },
    ];
    // Total portfolio starts at $2,000 ($1,000 + $1,000) and changes ONLY by the exact cash flows.
    const snapshots: PortfolioSnapshotRow[] = [
      { date: "2026-01-01", account_id: "plaid-brk", account: "Plaid Brokerage", value: 1000 },
      { date: "2026-01-01", account_id: "snap-ira", account: "SnapTrade IRA", value: 1000 },
      { date: "2026-01-02", account_id: "plaid-brk", account: "Plaid Brokerage", value: 1500 }, // +500 deposit
      { date: "2026-01-02", account_id: "snap-ira", account: "SnapTrade IRA", value: 1000 },
      { date: "2026-01-03", account_id: "plaid-brk", account: "Plaid Brokerage", value: 1300 }, // -200 withdrawal
      { date: "2026-01-03", account_id: "snap-ira", account: "SnapTrade IRA", value: 1000 },
      { date: "2026-01-04", account_id: "plaid-brk", account: "Plaid Brokerage", value: 1300 },
      { date: "2026-01-04", account_id: "snap-ira", account: "SnapTrade IRA", value: 2000 }, // +1000 contribution
      { date: "2026-01-05", account_id: "plaid-brk", account: "Plaid Brokerage", value: 1300 },
      { date: "2026-01-05", account_id: "snap-ira", account: "SnapTrade IRA", value: 1700 }, // -300 withdrawal
    ];
    const activity: PortfolioActivityRow[] = [
      ...plaidRows.map((t) => ({
        account_id: t.accountExternalId,
        date: t.date,
        type: t.type ?? null,
        subtype: t.subtype ?? null,
        security_id: t.securityExternalId ?? null,
        amount: t.amount ?? null,
      })),
      {
        account_id: snapMapped.tx.accountExternalId,
        date: snapMapped.tx.date,
        type: snapMapped.tx.type ?? null,
        subtype: snapMapped.tx.subtype ?? null,
        security_id: snapMapped.tx.securityExternalId ?? null,
        amount: snapMapped.tx.amount ?? null,
      },
      {
        account_id: snapWd.tx.accountExternalId,
        date: snapWd.tx.date,
        type: snapWd.tx.type ?? null,
        subtype: snapWd.tx.subtype ?? null,
        security_id: snapWd.tx.securityExternalId ?? null,
        amount: snapWd.tx.amount ?? null,
      },
    ];

    const res = computePortfolioReturnSeries({
      start_date: "2026-01-01",
      end_date: "2026-01-05",
      interval: "day",
      accounts,
      snapshots,
      activity,
    });
    assert.equal(res.mode, "twr");
    assert.deepEqual(res.points.map((p) => p.value), [100, 100, 100, 100, 100]);

    // Verify flipping any sign breaks the fixture (a deposit would show as a huge gain).
    const flipped = computePortfolioReturnSeries({
      start_date: "2026-01-01",
      end_date: "2026-01-05",
      interval: "day",
      accounts,
      snapshots,
      activity: activity.map((a) => ({ ...a, amount: a.amount == null ? null : -a.amount })),
    });
    assert.notDeepEqual(flipped.points.map((p) => p.value), [100, 100, 100, 100, 100]);
  });
});

describe("TWR math and edge cases (Conditions 2-6)", () => {
  const acct = (id = "a1", provider = "plaid", extra: Partial<PortfolioAccountMeta> = {}): PortfolioAccountMeta => ({
    account_id: id,
    account: `Account ${id}`,
    currency: "USD",
    provider,
    earliest_tx_date: "2026-01-01",
    ...extra,
  });

  test("Condition 2: deposit-only scenario returns 0% TWR while value_change shows the deposit", () => {
    const snapshots: PortfolioSnapshotRow[] = [
      { date: "2026-01-01", account_id: "a1", account: "Brokerage", value: 1000 },
      { date: "2026-01-02", account_id: "a1", account: "Brokerage", value: 1500 },
      { date: "2026-01-03", account_id: "a1", account: "Brokerage", value: 2000 },
    ];
    const activity: PortfolioActivityRow[] = [
      { account_id: "a1", date: "2026-01-02", type: "cash", subtype: "deposit", amount: 500 },
      { account_id: "a1", date: "2026-01-03", type: "cash", subtype: "contribution", amount: 500 },
    ];

    const twr = computePortfolioReturnSeries({
      start_date: "2026-01-01",
      interval: "day",
      accounts: [acct("a1", "plaid")],
      snapshots,
      activity,
    });
    assert.equal(twr.mode, "twr");
    assert.equal(twr.label, TWR_LABEL);
    assert.deepEqual(twr.points.map((p) => p.value), [100, 100, 100]);

    const vc = computePortfolioReturnSeries({
      start_date: "2026-01-01",
      interval: "day",
      accounts: [acct("a1", "simplefin")],
      snapshots,
      activity: [],
    });
    assert.equal(vc.mode, "value_change");
    assert.equal(vc.label, VALUE_CHANGE_LABEL);
    assert.deepEqual(vc.points.map((p) => p.value), [100, 150, 200]);
  });

  test("Condition 3: missing snapshot days roll flows into the next snapshot", () => {
    const snapshots: PortfolioSnapshotRow[] = [
      { date: "2026-01-01", account_id: "a1", account: "Brokerage", value: 1000 },
      // 01-02, 01-03, 01-04 have no snapshots
      { date: "2026-01-05", account_id: "a1", account: "Brokerage", value: 1650 },
    ];
    const activity: PortfolioActivityRow[] = [
      { account_id: "a1", date: "2026-01-02", type: "cash", subtype: "deposit", amount: 300 },
      { account_id: "a1", date: "2026-01-04", type: "cash", subtype: "deposit", amount: 200 },
    ];
    const res = computePortfolioReturnSeries({
      start_date: "2026-01-01",
      interval: "day",
      accounts: [acct()],
      snapshots,
      activity,
    });
    assert.equal(res.mode, "twr");
    // F = 500 -> r = (1650 - 1000 - 500) / (1000 + 250) = 150 / 1250 = 0.12
    assert.deepEqual(res.points, [
      { date: "2026-01-01", value: 100 },
      { date: "2026-01-05", value: 112 },
    ]);
  });

  test("Condition 4: account added mid-period does not count its opening balance as a gain", () => {
    const snapshots: PortfolioSnapshotRow[] = [
      { date: "2026-01-01", account_id: "a1", account: "Existing", value: 1000 },
      { date: "2026-01-02", account_id: "a1", account: "Existing", value: 1100 }, // +10%
      { date: "2026-01-02", account_id: "a2", account: "New Acct", value: 10000 }, // added mid-period
      { date: "2026-01-03", account_id: "a1", account: "Existing", value: 1100 },
      { date: "2026-01-03", account_id: "a2", account: "New Acct", value: 11100 }, // combined 11100 -> 12200 (+10% on 11100 is 12210; let's use exact +10%)
    ];
    // Make day 3 exact +10% on combined 11,100: 12,210 (e.g. a1=1210, a2=11000)
    snapshots[3].value = 1210;
    snapshots[4].value = 11000;

    const res = computePortfolioReturnSeries({
      start_date: "2026-01-01",
      interval: "day",
      accounts: [
        acct("a1", "plaid", { first_snapshot_date: "2026-01-01", earliest_tx_date: "2026-01-01" }),
        // a2's earliest tx is after start_date, but <= its own first snapshot date (2026-01-02), so it qualifies!
        acct("a2", "plaid", { first_snapshot_date: "2026-01-02", earliest_tx_date: "2026-01-02" }),
      ],
      snapshots,
      activity: [],
    });
    assert.equal(res.mode, "twr");
    assert.deepEqual(res.points.map((p) => p.value), [100, 110, 121]);
  });

  test("Condition 5: inter-account cash transfer between two included accounts nets ~0", () => {
    const snapshots: PortfolioSnapshotRow[] = [
      { date: "2026-01-01", account_id: "a1", account: "Brok 1", value: 5000 },
      { date: "2026-01-01", account_id: "a2", account: "Brok 2", value: 5000 },
      // Day 2: $1,000 leaves a1 (in transit)
      { date: "2026-01-02", account_id: "a1", account: "Brok 1", value: 4000 },
      { date: "2026-01-02", account_id: "a2", account: "Brok 2", value: 5000 },
      // Day 3: $1,000 arrives in a2
      { date: "2026-01-03", account_id: "a1", account: "Brok 1", value: 4000 },
      { date: "2026-01-03", account_id: "a2", account: "Brok 2", value: 6000 },
    ];
    const activity: PortfolioActivityRow[] = [
      { account_id: "a1", date: "2026-01-02", type: "transfer", subtype: "transfer", security_id: null, amount: -1000 },
      { account_id: "a2", date: "2026-01-03", type: "transfer", subtype: "transfer", security_id: "CUR:USD", security_type: "cash", amount: 1000 },
    ];
    const res = computePortfolioReturnSeries({
      start_date: "2026-01-01",
      interval: "day",
      accounts: [acct("a1"), acct("a2")],
      snapshots,
      activity,
    });
    assert.equal(res.mode, "twr");
    for (const p of res.points) near(p.value, 100, p.date);
  });

  test("Condition 6a: tiny denominator (< $1.00) yields r = 0 and a warning", () => {
    const res = computePortfolioReturnSeries({
      start_date: "2026-01-01",
      interval: "day",
      accounts: [acct()],
      snapshots: [
        { date: "2026-01-01", account_id: "a1", account: "Brok", value: 0.5 },
        { date: "2026-01-02", account_id: "a1", account: "Brok", value: 2.0 },
      ],
      activity: [],
    });
    assert.equal(res.mode, "twr");
    assert.deepEqual(res.points.map((p) => p.value), [100, 100]);
    assert.equal(res.warnings.length, 1);
    assert.match(res.warnings[0], /2026-01-02/);

    // Large negative flow driving V_prev + 0.5*F < 1.00 also yields r = 0 + warning
    const negDenom = computePortfolioReturnSeries({
      start_date: "2026-01-01",
      interval: "day",
      accounts: [acct()],
      snapshots: [
        { date: "2026-01-01", account_id: "a1", account: "Brok", value: 500 },
        { date: "2026-01-02", account_id: "a1", account: "Brok", value: 0 },
      ],
      activity: [{ account_id: "a1", date: "2026-01-02", type: "cash", subtype: "withdrawal", amount: -1000 }],
    });
    assert.equal(negDenom.mode, "twr");
    assert.deepEqual(negDenom.points.map((p) => p.value), [100, 100]);
    assert.equal(negDenom.warnings.length, 1);
  });

  test("Condition 6b: 50% guard fires ONLY with V_prev >= 100 and F == 0, downgrading with date warning", () => {
    // V_prev < 100: guard does NOT fire
    const small = computePortfolioReturnSeries({
      start_date: "2026-01-01",
      interval: "day",
      accounts: [acct()],
      snapshots: [
        { date: "2026-01-01", account_id: "a1", account: "Brok", value: 99 },
        { date: "2026-01-02", account_id: "a1", account: "Brok", value: 200 },
      ],
      activity: [],
    });
    assert.equal(small.mode, "twr");
    assert.equal(small.warnings.length, 0);

    // F != 0: guard does NOT fire even if |r| > 0.5 and V_prev >= 100
    const withFlow = computePortfolioReturnSeries({
      start_date: "2026-01-01",
      interval: "day",
      accounts: [acct()],
      snapshots: [
        { date: "2026-01-01", account_id: "a1", account: "Brok", value: 1000 },
        { date: "2026-01-02", account_id: "a1", account: "Brok", value: 2500 },
      ],
      activity: [{ account_id: "a1", date: "2026-01-02", type: "cash", subtype: "deposit", amount: 500 }],
    });
    assert.equal(withFlow.mode, "twr");
    assert.equal(withFlow.warnings.length, 0);

    // Exactly 50% (r = 0.5): guard does NOT fire (must be > 0.5)
    const exact50 = computePortfolioReturnSeries({
      start_date: "2026-01-01",
      interval: "day",
      accounts: [acct()],
      snapshots: [
        { date: "2026-01-01", account_id: "a1", account: "Brok", value: 100 },
        { date: "2026-01-02", account_id: "a1", account: "Brok", value: 150 },
      ],
      activity: [],
    });
    assert.equal(exact50.mode, "twr");

    // V_prev >= 100, |r| > 0.5, F == 0: guard FIRES and downgrades to value_change with date warning
    const tripped = computePortfolioReturnSeries({
      start_date: "2026-01-01",
      interval: "day",
      accounts: [acct()],
      snapshots: [
        { date: "2026-01-01", account_id: "a1", account: "Brok", value: 100 },
        { date: "2026-01-02", account_id: "a1", account: "Brok", value: 160 },
      ],
      activity: [],
    });
    assert.equal(tripped.mode, "value_change");
    assert.equal(tripped.label, VALUE_CHANGE_LABEL);
    assert.deepEqual(tripped.points.map((p) => p.value), [100, 160]);
    assert.equal(tripped.warnings.length, 1);
    assert.match(tripped.warnings[0], /2026-01-02/);

    // Earlier <$1.00 denominator day does NOT leak "daily return set to 0%" if a later step downgrades to value_change
    const subDollarThenDowngrade = computePortfolioReturnSeries({
      start_date: "2026-01-01",
      interval: "day",
      accounts: [acct()],
      snapshots: [
        { date: "2026-01-01", account_id: "a1", account: "Brok", value: 0.5 },
        { date: "2026-01-02", account_id: "a1", account: "Brok", value: 100 },
        { date: "2026-01-03", account_id: "a1", account: "Brok", value: 160 },
      ],
      activity: [],
    });
    assert.equal(subDollarThenDowngrade.mode, "value_change");
    assert.equal(subDollarThenDowngrade.warnings.length, 1);
    assert.match(subDollarThenDowngrade.warnings[0], /2026-01-03/);
    assert.ok(subDollarThenDowngrade.warnings.every((w) => !w.includes("daily return set to 0%")));
  });
});

describe("Coverage, in-kind transfers, ambiguous and non-flow classification (Conditions 7-9)", () => {
  test("Condition 7: SimpleFIN, plugin providers, late activity start, currency exclusion, and account_id filter", () => {
    const snapshots: PortfolioSnapshotRow[] = [
      { date: "2026-01-01", account_id: "plaid-1", account: "Plaid IRA", value: 1000 },
      { date: "2026-01-01", account_id: "sf-1", account: "SimpleFIN 401k", value: 2000 },
      { date: "2026-01-01", account_id: "eur-1", account: "Euro Brok", value: 5000 },
      { date: "2026-01-02", account_id: "plaid-1", account: "Plaid IRA", value: 1100 },
      { date: "2026-01-02", account_id: "sf-1", account: "SimpleFIN 401k", value: 2200 },
      { date: "2026-01-02", account_id: "eur-1", account: "Euro Brok", value: 9000 },
    ];
    const accounts: PortfolioAccountMeta[] = [
      { account_id: "plaid-1", account: "Plaid IRA", currency: "USD", provider: "plaid", earliest_tx_date: "2026-01-01" },
      { account_id: "sf-1", account: "SimpleFIN 401k", currency: "USD", provider: "simplefin", earliest_tx_date: null },
      { account_id: "eur-1", account: "Euro Brok", currency: "EUR", provider: "plaid", earliest_tx_date: "2026-01-01" },
    ];

    const all = computePortfolioReturnSeries({ start_date: "2026-01-01", interval: "day", accounts, snapshots, activity: [] });
    assert.equal(all.mode, "value_change");
    assert.deepEqual(all.points.map((p) => p.value), [100, 110]); // EUR excluded from sums
    assert.deepEqual(all.excluded, [
      { account_id: "eur-1", account: "Euro Brok", reason: "currency" },
      { account_id: "sf-1", account: "SimpleFIN 401k", reason: "no activity feed" },
    ]);

    // Filtering to the qualifying Plaid account yields TWR
    const single = computePortfolioReturnSeries({ start_date: "2026-01-01", interval: "day", account_id: "plaid-1", accounts, snapshots, activity: [] });
    assert.equal(single.mode, "twr");
    assert.deepEqual(single.excluded, []);
    assert.deepEqual(single.points.map((p) => p.value), [100, 110]);

    // Plugin provider does not qualify
    const pluginRes = computePortfolioReturnSeries({
      start_date: "2026-01-01",
      interval: "day",
      accounts: [{ account_id: "x1", account: "Plugin Acct", currency: "USD", provider: "x_custom", earliest_tx_date: "2025-12-01" }],
      snapshots: [
        { date: "2026-01-01", account_id: "x1", account: "Plugin Acct", value: 1000 },
        { date: "2026-01-02", account_id: "x1", account: "Plugin Acct", value: 1100 },
      ],
      activity: [],
    });
    assert.equal(pluginRes.mode, "value_change");
    assert.deepEqual(pluginRes.excluded, [{ account_id: "x1", account: "Plugin Acct", reason: "no activity feed" }]);

    // Activity starting after max(start_date, first_snapshot_date) -> value_change
    const lateStart = computePortfolioReturnSeries({
      start_date: "2026-01-01",
      interval: "day",
      accounts: [{ account_id: "p2", account: "Late Plaid", currency: "USD", provider: "plaid", first_snapshot_date: "2026-01-01", earliest_tx_date: "2026-01-10" }],
      snapshots: [
        { date: "2026-01-01", account_id: "p2", account: "Late Plaid", value: 1000 },
        { date: "2026-01-02", account_id: "p2", account: "Late Plaid", value: 1050 },
      ],
      activity: [],
    });
    assert.equal(lateStart.mode, "value_change");
    assert.deepEqual(lateStart.excluded, [{ account_id: "p2", account: "Late Plaid", reason: "activity history starts 2026-01-10" }]);
  });

  test("Condition 8a: in-kind transfer downgrades to value_change with warning and excluded reason", () => {
    const res = computePortfolioReturnSeries({
      start_date: "2026-01-01",
      interval: "day",
      accounts: [{ account_id: "a1", account: "Brokerage", currency: "USD", provider: "plaid", earliest_tx_date: "2026-01-01" }],
      snapshots: [
        { date: "2026-01-01", account_id: "a1", account: "Brokerage", value: 1000 },
        { date: "2026-01-02", account_id: "a1", account: "Brokerage", value: 2500 },
      ],
      activity: [
        { account_id: "a1", date: "2026-01-02", type: "transfer", subtype: "transfer", security_id: "sec-aapl", security_type: "equity", amount: 0 },
      ],
    });
    assert.equal(res.mode, "value_change");
    assert.equal(res.label, VALUE_CHANGE_LABEL);
    assert.deepEqual(res.excluded, [{ account_id: "a1", account: "Brokerage", reason: "in-kind transfer on 2026-01-02" }]);
    assert.equal(res.warnings.length, 1);
    assert.match(res.warnings[0], /in-kind transfer/i);
    assert.match(res.warnings[0], /2026-01-02/);
  });

  test("Condition 8b: ambiguous subtypes are non-flow + warning when non-zero; transfer fee, dividends, fees, buys are non-flow without warning", () => {
    const res = computePortfolioReturnSeries({
      start_date: "2026-01-01",
      interval: "day",
      accounts: [{ account_id: "a1", account: "Brokerage", currency: "USD", provider: "plaid", earliest_tx_date: "2026-01-01" }],
      snapshots: [
        { date: "2026-01-01", account_id: "a1", account: "Brokerage", value: 1000 },
        { date: "2026-01-02", account_id: "a1", account: "Brokerage", value: 1025 },
      ],
      activity: [
        // Non-flows (no warnings, not counted in F):
        { account_id: "a1", date: "2026-01-02", type: "cash", subtype: "dividend", amount: 30 },
        { account_id: "a1", date: "2026-01-02", type: "transfer", subtype: "transfer fee", amount: -5 },
        { account_id: "a1", date: "2026-01-02", type: "buy", subtype: "buy", amount: -500 },
        // Ambiguous with 0 amount -> no warning
        { account_id: "a1", date: "2026-01-02", type: "cash", subtype: "distribution", amount: 0 },
        // Ambiguous with non-zero amount -> non-flow + warning
        { account_id: "a1", date: "2026-01-02", type: "transfer", subtype: "send", amount: -100 },
        { account_id: "a1", date: "2026-01-02", type: "transfer", subtype: "send", amount: -50 },
        { account_id: "a1", date: "2026-01-02", type: "other", subtype: "crypto airdrop", amount: 25 },
        { account_id: "a1", date: "2026-01-02", type: "Cash", subtype: "Distribution", amount: 10 },
        { account_id: "a1", date: "2026-01-02", type: "cash", subtype: "distribution", amount: 15 },
      ],
    });
    assert.equal(res.mode, "twr");
    // F = 0, so r = (1025 - 1000) / 1000 = +2.5%
    assert.deepEqual(res.points.map((p) => p.value), [100, 102.5]);
    assert.equal(res.warnings.length, 3);
    assert.match(res.warnings[0], /2 activity items.*"send"/);
    assert.match(res.warnings[1], /1 activity item.*"crypto airdrop"/);
    assert.match(res.warnings[2], /2 activity items.*"distribution"/);
  });

  test("Condition 9: every Plaid SDK InvestmentTransactionSubtype value is explicitly classified", () => {
    const sdkSubtypes = Object.values(InvestmentTransactionSubtype);
    assert.ok(sdkSubtypes.length >= 45);
    for (const subtype of sdkSubtypes) {
      assert.ok(
        Object.hasOwn(ACTIVITY_CLASSIFICATION, subtype),
        `Plaid InvestmentTransactionSubtype "${subtype}" is missing from ACTIVITY_CLASSIFICATION`,
      );
      const kind = ACTIVITY_CLASSIFICATION[subtype];
      assert.ok(["flow", "cash_transfer", "non_flow", "ambiguous"].includes(kind), `unexpected kind ${kind} for ${subtype}`);
    }
    // Verify Plaid InvestmentTransactionType values interact cleanly with classifyActivity
    assert.equal(classifyActivity({ type: InvestmentTransactionType.Cash, subtype: InvestmentTransactionSubtype.Deposit }), "flow");
    assert.equal(classifyActivity({ type: InvestmentTransactionType.Cash, subtype: InvestmentTransactionSubtype.Contribution }), "flow");
    assert.equal(classifyActivity({ type: InvestmentTransactionType.Cash, subtype: InvestmentTransactionSubtype.Withdrawal }), "flow");
    assert.equal(classifyActivity({ type: InvestmentTransactionType.Transfer, subtype: InvestmentTransactionSubtype.Transfer, security_id: null }), "flow");
    assert.equal(classifyActivity({ type: InvestmentTransactionType.Transfer, subtype: InvestmentTransactionSubtype.Transfer, security_id: "" }), "flow");
    assert.equal(classifyActivity({ type: InvestmentTransactionType.Transfer, subtype: InvestmentTransactionSubtype.Transfer, security_id: "s1", security_type: "equity" }), "in_kind_transfer");
    assert.equal(classifyActivity({ type: InvestmentTransactionType.Transfer, subtype: InvestmentTransactionSubtype.TransferFee }), "non_flow");
    assert.equal(classifyActivity({ type: InvestmentTransactionType.Cancel, subtype: "cancel" }), "non_flow");
    assert.equal(classifyActivity({ type: InvestmentTransactionType.Cash, subtype: InvestmentTransactionSubtype.Distribution }), "ambiguous");
    assert.equal(classifyActivity({ type: InvestmentTransactionType.Transfer, subtype: InvestmentTransactionSubtype.Send }), "ambiguous");
    assert.equal(classifyActivity({ type: InvestmentTransactionType.Transfer, subtype: InvestmentTransactionSubtype.Request }), "ambiguous");
  });

  test("bucketing: default interval is week (Monday), supports day and month with last-per-bucket", () => {
    const snapshots: PortfolioSnapshotRow[] = [
      { date: "2026-01-01", account_id: "a1", account: "Brok", value: 1000 }, // Thu (week of 2025-12-29)
      { date: "2026-01-02", account_id: "a1", account: "Brok", value: 1050 }, // Fri (week of 2025-12-29)
      { date: "2026-01-05", account_id: "a1", account: "Brok", value: 1100 }, // Mon (week of 2026-01-05)
      { date: "2026-02-02", account_id: "a1", account: "Brok", value: 1200 }, // Mon (week of 2026-02-02)
    ];
    const accounts: PortfolioAccountMeta[] = [{ account_id: "a1", account: "Brok", currency: "USD", provider: "plaid", earliest_tx_date: "2026-01-01" }];
    const week = computePortfolioReturnSeries({ start_date: "2026-01-01", accounts, snapshots, activity: [] });
    assert.deepEqual(week.points, [
      { date: "2026-01-02", value: 105 },
      { date: "2026-01-05", value: 110 },
      { date: "2026-02-02", value: 120 },
    ]);
    const month = computePortfolioReturnSeries({ start_date: "2026-01-01", interval: "month", accounts, snapshots, activity: [] });
    assert.deepEqual(month.points, [
      { date: "2026-01-05", value: 110 },
      { date: "2026-02-02", value: 120 },
    ]);
  });

  test("demoProvider generates investmentTransactions on or before epoch for both ira and brk across month-end dates", async () => {
    for (const today of ["2026-01-31", "2026-03-31", "2026-12-02"]) {
      const batch = await demoProvider.sync(
        { config: {}, today, baseUrl: "" },
        { externalId: "demo-test", secret: null, cursor: null },
      );
      const epoch = (batch.cursor as { epoch: string }).epoch;
      const invTx = batch.investmentTransactions ?? [];
      assert.ok(invTx.every((t) => t.date <= today), `no future tx for ${today}`);

      const earliestIra = invTx.filter((t) => t.accountExternalId === "ira").map((t) => t.date).sort()[0];
      const earliestBrk = invTx.filter((t) => t.accountExternalId === "brk").map((t) => t.date).sort()[0];
      assert.ok(earliestIra && earliestIra <= epoch, `ira earliest ${earliestIra} <= epoch ${epoch} for ${today}`);
      assert.ok(earliestBrk && earliestBrk <= epoch, `brk earliest ${earliestBrk} <= epoch ${epoch} for ${today}`);
    }
  });

  test("computePortfolioReturnSeries accepts provider 'demo' while rejecting simplefin and unknown providers", () => {
    const snapshots: PortfolioSnapshotRow[] = [
      { date: "2026-01-01", account_id: "a1", account: "Demo IRA", value: 1000 },
      { date: "2026-01-02", account_id: "a1", account: "Demo IRA", value: 1100 },
    ];
    const demoRes = computePortfolioReturnSeries({
      start_date: "2026-01-01",
      interval: "day",
      accounts: [{ account_id: "a1", account: "Demo IRA", currency: "USD", provider: "demo", earliest_tx_date: "2026-01-01" }],
      snapshots,
      activity: [],
    });
    assert.equal(demoRes.mode, "twr");
    assert.deepEqual(demoRes.excluded, []);

    for (const provider of ["simplefin", "custom-plugin"]) {
      const res = computePortfolioReturnSeries({
        start_date: "2026-01-01",
        interval: "day",
        accounts: [{ account_id: "a1", account: "Demo IRA", currency: "USD", provider, earliest_tx_date: "2026-01-01" }],
        snapshots,
        activity: [],
      });
      assert.equal(res.mode, "value_change");
      assert.deepEqual(res.excluded, [{ account_id: "a1", account: "Demo IRA", reason: "no activity feed" }]);
    }
  });
});
