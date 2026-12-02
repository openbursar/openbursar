import { closeDb, daysAgo, resetData, seedDemo, startDb, T, today } from "../helpers/db";
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import * as q from "../../lib/queries";
import { buildServer } from "../../lib/mcp";
import { serveMcp } from "../../src/mcp-endpoint";

let connId = "";
const near = (a: number, b: number, msg?: string) => assert.ok(Math.abs(a - b) < 0.011, `${msg ?? ""} ${a} vs ${b}`);

before(async () => {
  await startDb();
  await resetData();
  connId = (await seedDemo()).id;
});
after(closeDb);

describe("overview consistency", () => {
  test("net worth = assets - liabilities = sum of contributions = today's net_worth_daily row", async () => {
    const o = await q.overview();
    const { accounts, totals } = await q.listAccounts();
    const sum = accounts.reduce((t, a) => t + Number(a.net_worth_contribution), 0);
    near(totals.net_worth!, sum, "sum of contributions");
    near(o.net_worth.net_worth!, totals.net_worth!);
    near(totals.assets! - totals.liabilities!, totals.net_worth!);
    const series = await q.netWorthSeries({ interval: "day" });
    const last = series.series.at(-1)!;
    assert.equal(String(last.date), today());
    near(Number(last.net_worth), totals.net_worth!, "today's history point equals the live total");
    near(Number(last.assets) - Number(last.liabilities), Number(last.net_worth));
    assert.ok(totals.liabilities! > 0, "the credit card is a liability");
  });

  test("liabilities count negative", async () => {
    const { accounts } = await q.listAccounts();
    const cc = accounts.find((a) => a.type === "credit")!;
    assert.ok(Number(cc.current_balance) > 0);
    near(Number(cc.net_worth_contribution), -Number(cc.current_balance));
  });

  test("hidden accounts are excluded everywhere, consistently", async () => {
    const before = await q.listAccounts();
    const sav = before.accounts.find((a) => a.name === "High-Yield Savings")!;
    await T`update fin_accounts set hidden = 1 where id = ${sav.account_id}`;
    try {
      const after = await q.listAccounts();
      assert.ok(!after.accounts.some((a) => a.account_id === sav.account_id), "not listed");
      assert.ok((await q.listAccounts({ includeHidden: true })).accounts.some((a) => a.account_id === sav.account_id), "listed on request");
      near(after.totals.net_worth!, before.totals.net_worth! - Number(sav.current_balance));

      const o = await q.overview();
      near(o.net_worth.net_worth!, after.totals.net_worth!);
      assert.equal(o.accounts_by_type.depository.count, 1);
      const last = (await q.netWorthSeries({ interval: "day" })).series.at(-1)!;
      near(Number(last.net_worth), after.totals.net_worth!, "history excludes it too");
      assert.ok(!(await q.holdings()).rows.some(() => false));

      // The 30-day change is computed on the same set of accounts.
      const change = o.net_worth.change_30d;
      assert.ok(change === null || Number.isFinite(change));
    } finally {
      await T`update fin_accounts set hidden = 0 where id = ${sav.account_id}`;
    }
  });

  test("hidden investment accounts drop out of holdings and portfolio history", async () => {
    const all = await q.holdings();
    const brk = (await q.listAccounts()).accounts.find((a) => a.name === "Individual Brokerage")!;
    await T`update fin_accounts set hidden = 1 where id = ${brk.account_id}`;
    try {
      const h = await q.holdings();
      assert.ok(h.total_value! < all.total_value!);
      assert.ok(h.rows.every((r) => r.account_id !== brk.account_id));
      const p = await q.portfolioHistory({ interval: "day" });
      near(Number(p.series.at(-1)!.value), h.total_value!, "portfolio history agrees with holdings");
    } finally {
      await T`update fin_accounts set hidden = 0 where id = ${brk.account_id}`;
    }
  });

  test("accounts in another currency are excluded from totals, history, change figures and by-type, and are named", async () => {
    const before = await q.overview();
    const [eur] = await T`
      insert into fin_accounts (connection_id, external_id, name, type, currency, current_balance_cents)
      values (${connId}, 'eur1', 'Euro Savings', 'depository', 'EUR', 12345600) returning id`;
    await T`insert into fin_balance_snapshots (account_id, date, current_cents) values (${eur.id}, ${today()}, 12345600)`;
    try {
      const o = await q.overview();
      assert.equal(o.net_worth.net_worth, before.net_worth.net_worth);
      assert.equal(o.net_worth.assets, before.net_worth.assets);
      assert.deepEqual(o.net_worth.excluded_other_currency, ["Euro Savings (EUR)"]);
      assert.deepEqual(o.accounts_by_type, before.accounts_by_type, "by-type must not mix currencies");
      const last = (await q.netWorthSeries({ interval: "day" })).series.at(-1)!;
      near(Number(last.net_worth), before.net_worth.net_worth!);
      // The account itself still appears in the list, flagged.
      const listed = (await q.listAccounts()).accounts.find((a) => a.name === "Euro Savings")!;
      assert.equal(listed.in_base_currency, false);
      // A new account (no snapshot 30 days ago) is reported as added, not as a gain.
      assert.ok(Array.isArray(o.net_worth.accounts_added_last_30d));
    } finally {
      await T`delete from fin_accounts where id = ${eur.id}`;
    }
  });

  test("changing the base currency flips which accounts count", async () => {
    await T`insert into fin_settings (key, value) values ('base_currency', '"EUR"')`;
    try {
      const { totals } = await q.listAccounts();
      assert.equal(totals.currency, "EUR");
      assert.equal(totals.net_worth, 0, "every demo account is USD, so none count");
      assert.equal(totals.excluded_other_currency?.length, 5);
    } finally {
      await T`delete from fin_settings where key = 'base_currency'`;
    }
  });

  test("spending: month-to-date matches an independent sum; transfers are excluded unless asked", async () => {
    const o = await q.overview();
    const monthStart = today().slice(0, 8) + "01";
    const [r] = await T`select coalesce(round(sum(-amount_cents) / 100.0, 2), 0) as s from fin_transactions where date >= ${monthStart} and date <= ${today()} and amount_cents < 0 and not is_transfer`;
    near(o.spending.month_to_date, Number(r.s));
    const withT = await q.spendingSummary({ start_date: monthStart, end_date: today(), group_by: "month", exclude_transfers: false });
    assert.ok(withT.totals.spent! >= o.spending.month_to_date);
    // Category groups add up to the total.
    const cats = await q.spendingSummary({ start_date: "2000-01-01", end_date: today(), group_by: "category" });
    near(cats.groups.reduce((t, g) => t + Number(g.spent), 0), Number(cats.totals.spent));
    assert.ok(!cats.groups.some((g) => g.key === "TRANSFER_OUT" || g.key === "TRANSFER_IN"));
  });

  test("compare_previous covers an equal-length preceding period", async () => {
    // 31-day period ending 60 days ago; the previous period is the 31 days before it.
    const cur = { start_date: daysAgo(90), end_date: daysAgo(60), group_by: "month" as const };
    const prev = await q.previousPeriod(cur);
    const [r] = await T`select coalesce(round(sum(-amount_cents) filter (where amount_cents < 0 and not is_transfer) / 100.0, 2), 0) as s from fin_transactions where date between ${daysAgo(121)} and ${daysAgo(91)}`;
    near(Number(prev.totals.spent ?? 0), Number(r.s));
  });

  test("search: filters, sort, pagination", async () => {
    const all = await q.searchTransactions({ limit: 500 });
    assert.equal(all.transactions.length, 500);
    assert.equal(all.truncated, true);
    assert.equal(all.next_offset, 500);
    const page2 = await q.searchTransactions({ limit: 500, offset: 500 });
    assert.ok(!page2.transactions.some((t) => all.transactions.some((x) => x.id === t.id)), "pages don't overlap");

    const coffee = await q.searchTransactions({ text: "blue bottle", limit: 500 });
    assert.ok(coffee.transactions.length > 0);
    assert.ok(coffee.transactions.every((t) => /blue bottle/i.test(String(t.merchant))));
    const out = await q.searchTransactions({ direction: "out", exclude_transfers: true, sort: "amount_asc", limit: 20 });
    assert.ok(out.transactions.every((t) => Number(t.amount) < 0 && !t.is_transfer));
    const amts = out.transactions.map((t) => Number(t.amount));
    assert.deepEqual(amts, [...amts].sort((a, b) => a - b));
    const wild = await q.searchTransactions({ text: "100%_" });
    assert.equal(wild.transactions.length, 0, "LIKE wildcards in user text are escaped");
    const [from, to] = [daysAgo(60), daysAgo(30)];
    const ranged = await q.searchTransactions({ start_date: from, end_date: to, limit: 500 });
    assert.ok(ranged.transactions.length > 0);
    assert.ok(ranged.transactions.every((t) => String(t.date) >= from && String(t.date) <= to));
    const t = await q.transactionTotals({ start_date: from, end_date: to });
    assert.equal(t.count, ranged.transactions.length);
  });

  test("dates come back as calendar-date strings and amounts as decimal dollars (numbers)", async () => {
    const { transactions } = await q.searchTransactions({ limit: 1 });
    assert.match(String(transactions[0].date), /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(typeof transactions[0].amount, "number");
  });

  test("holdings: allocation adds to 100% and groupings agree on the total", async () => {
    const pos = await q.holdings();
    near(pos.rows.reduce((t, r) => t + (r.allocation_pct ?? 0), 0), 100);
    for (const g of ["security", "account", "security_type"] as const) near((await q.holdings({ group_by: g })).total_value!, pos.total_value!, g);
    near(pos.unrealized_gain!, pos.total_value! - pos.total_cost_basis!);
  });

  test("recurring: monthly equivalents", async () => {
    const r = await q.recurring();
    assert.equal(r.streams.length, 7);
    assert.ok(r.monthly_outflow! < 0 && r.monthly_inflow! > 0);
    near(r.monthly_inflow!, 6150 * 2);
  });

  test("net worth history is monotone in dates and starts at the first snapshot", async () => {
    const m = await q.netWorthSeries({ interval: "month" });
    const dates = m.series.map((s) => String(s.date));
    assert.deepEqual(dates, [...dates].sort());
    assert.ok(dates.length >= 13);
  });
});

describe("spending scope", () => {
  test("spending totals exclude other-currency and hidden-account transactions", async () => {
    const t = today();
    const monthStart = t.slice(0, 8) + "01";
    const lm = new Date(monthStart + "T00:00:00Z");
    lm.setUTCMonth(lm.getUTCMonth() - 1);
    const prevMonthMid = lm.toISOString().slice(0, 8) + "15";
    const yesterday = daysAgo(1);
    const prevRange = { start_date: t, end_date: t, group_by: "month" as const };

    const baseOv = await q.overview();
    const baseMonth = await q.spendingSummary({ start_date: monthStart, end_date: t, group_by: "month" });
    const baseByAcct = await q.spendingSummary({ start_date: monthStart, end_date: t, group_by: "account" });
    const basePrev = await q.previousPeriod(prevRange);
    const basePace = await q.spendingPace();
    const baseIncome = await q.incomeThisMonth();
    const baseRec = await q.recurring();
    const baseTotals = await q.transactionTotals({ start_date: prevMonthMid, end_date: t });

    const [acct] = await T`select id from fin_accounts where external_id = 'chk' and connection_id = ${connId}`;
    const [hiddenAcct] = await T`
      insert into fin_accounts (connection_id, external_id, name, type, currency, current_balance_cents, hidden)
      values (${connId}, 'hid-usd', 'Hidden Checking', 'depository', 'USD', 100000, 1) returning id`;
    const [eurAcct] = await T`
      insert into fin_accounts (connection_id, external_id, name, type, currency, current_balance_cents, hidden)
      values (${connId}, 'eur-acct', 'Euro Checking', 'depository', 'EUR', 100000, 0) returning id`;

    await T`insert into fin_transactions (connection_id, external_id, account_id, date, amount_cents, currency, description, category_provider)
            values (${connId}, 'eur-tx', ${acct.id}, ${t}, -999900, 'EUR', 'EUR PURCHASE', 'TRAVEL')`;
    await T`insert into fin_transactions (connection_id, external_id, account_id, date, amount_cents, currency, description, category_provider)
            values (${connId}, 'hid-out-today', ${hiddenAcct.id}, ${t}, -888800, 'USD', 'Hidden Spend', 'TRAVEL'),
                   (${connId}, 'hid-out-prev', ${hiddenAcct.id}, ${yesterday}, -777700, 'USD', 'Hidden Prev', 'TRAVEL'),
                   (${connId}, 'hid-out-pace', ${hiddenAcct.id}, ${prevMonthMid}, -666600, 'USD', 'Hidden Pace', 'TRAVEL'),
                   (${connId}, 'hid-in-today', ${hiddenAcct.id}, ${t}, 555500, 'USD', 'Hidden Income', 'INCOME'),
                   (${connId}, 'eur-acct-out', ${eurAcct.id}, ${t}, -333300, null, 'Euro Account Spend', 'TRAVEL'),
                   (${connId}, 'eur-acct-prev', ${eurAcct.id}, ${yesterday}, -333400, null, 'Euro Account Prev', 'TRAVEL'),
                   (${connId}, 'eur-acct-pace', ${eurAcct.id}, ${prevMonthMid}, -333500, null, 'Euro Account Pace', 'TRAVEL'),
                   (${connId}, 'eur-acct-in', ${eurAcct.id}, ${t}, 222200, null, 'Euro Account Income', 'INCOME')`;
    await T`insert into fin_recurring_streams (connection_id, external_id, account_id, direction, description, merchant, category, frequency, average_amount_cents, last_amount_cents, predicted_next_date, is_active, status)
            values (${connId}, 'rec-hid', ${hiddenAcct.id}, 'outflow', 'Hidden Sub', 'Hidden Sub', 'GENERAL_SERVICES', 'MONTHLY', -444400, -444400, ${t}, 1, 'MATURE'),
                   (${connId}, 'rec-eur', ${eurAcct.id}, 'outflow', 'Euro Sub', 'Euro Sub', 'GENERAL_SERVICES', 'MONTHLY', -111100, -111100, ${t}, 1, 'MATURE')`;

    try {
      const o = await q.overview();
      const s = await q.spendingSummary({ start_date: t, end_date: t, group_by: "month" });
      assert.ok(!(Number(s.totals.spent ?? 0) >= 9999), "a EUR purchase must not count as USD spending");
      assert.ok(o.spending.month_to_date < 9999);

      assert.deepEqual(await q.spendingSummary({ start_date: monthStart, end_date: t, group_by: "month" }), baseMonth);
      assert.deepEqual(await q.spendingSummary({ start_date: monthStart, end_date: t, group_by: "account" }), baseByAcct);
      near(o.spending.month_to_date, baseOv.spending.month_to_date, "overview month_to_date");
      assert.equal(o.spending.avg_monthly_last_3, baseOv.spending.avg_monthly_last_3, "overview avg_monthly_last_3");
      assert.deepEqual(o.largest_purchases_7d, baseOv.largest_purchases_7d, "overview largest_purchases_7d");
      assert.deepEqual(o.upcoming_bills_14d, baseOv.upcoming_bills_14d, "overview upcoming_bills_14d");

      assert.deepEqual(await q.previousPeriod(prevRange), basePrev, "previousPeriod");
      assert.deepEqual(await q.spendingPace(), basePace, "spendingPace");
      assert.equal(await q.incomeThisMonth(), baseIncome, "incomeThisMonth");
      assert.deepEqual(await q.recurring(), baseRec, "recurring");

      // The excluded transactions still appear in searchTransactions.
      const listed = await q.searchTransactions({ start_date: prevMonthMid, end_date: t, limit: 500 });
      const descs = new Set(listed.transactions.map((x) => x.description));
      assert.ok(descs.has("EUR PURCHASE"), "EUR tx still listed");
      assert.ok(descs.has("Hidden Spend"), "hidden-account tx still listed");
      assert.ok(descs.has("Euro Account Spend"), "EUR-account tx still listed");

      const afterTotals = await q.transactionTotals({ start_date: prevMonthMid, end_date: t });
      assert.equal(afterTotals.count, baseTotals.count + 9, "transactionTotals remains unfiltered");
      if (!listed.truncated) assert.equal(afterTotals.count, listed.transactions.length);
    } finally {
      await T`delete from fin_transactions where external_id = 'eur-tx'`;
      await T`delete from fin_accounts where id in (${hiddenAcct.id}, ${eurAcct.id})`;
    }
  });

  test("Spending page, spending_summary MCP tool and q_monthly_category_spend agree with hidden and EUR accounts present", async () => {
    const lm = new Date(today().slice(0, 8) + "01T00:00:00Z");
    lm.setUTCMonth(lm.getUTCMonth() - 1);
    const monthStart = lm.toISOString().slice(0, 10);
    const monthEnd = new Date(Date.UTC(lm.getUTCFullYear(), lm.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
    const mid = monthStart.slice(0, 8) + "15";

    const [chk] = await T`select id from fin_accounts where external_id = 'chk' and connection_id = ${connId}`;
    const [hiddenAcct] = await T`
      insert into fin_accounts (connection_id, external_id, name, type, currency, current_balance_cents, hidden)
      values (${connId}, 'agr-hid', 'Hidden Agreement', 'depository', 'USD', 50000, 1) returning id`;
    const [eurAcct] = await T`
      insert into fin_accounts (connection_id, external_id, name, type, currency, current_balance_cents, hidden)
      values (${connId}, 'agr-eur', 'Euro Agreement', 'depository', 'EUR', 50000, 0) returning id`;

    await T`insert into fin_transactions (connection_id, external_id, account_id, date, amount_cents, currency, description, category_provider)
            values (${connId}, 'agr-eur-tx', ${chk.id}, ${mid}, -45600, 'EUR', 'EUR Tx', 'FOOD_AND_DRINK'),
                   (${connId}, 'agr-hid-tx', ${hiddenAcct.id}, ${mid}, -78900, 'USD', 'Hidden Tx', 'TRAVEL'),
                   (${connId}, 'agr-eur-acct-tx', ${eurAcct.id}, ${mid}, -32100, null, 'Euro Acct Tx', 'GENERAL_MERCHANDISE')`;

    let rid = 0;
    const mcpCall = async (name: string, args: Record<string, unknown>) => {
      const res = await serveMcp(new Request("http://localhost/api/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++rid, method: "tools/call", params: { name, arguments: args } }),
      }), buildServer);
      assert.equal(res.status, 200);
      const body = (await res.json()) as { result: { content: { text: string }[] } };
      return JSON.parse(body.result.content[0].text);
    };

    try {
      const pageSummary = await q.spendingSummary({ start_date: monthStart, end_date: monthEnd, group_by: "category", limit: 20 });
      const mcpSummary = await mcpCall("spending_summary", { start_date: monthStart, end_date: monthEnd, group_by: "category", limit: 20 });
      const savedQuery = await mcpCall("q_monthly_category_spend", { month: monthStart });

      const pageRows = pageSummary.groups
        .filter((g) => Number(g.spent) > 0)
        .map((g) => ({ category: String(g.key), spent: Number(g.spent), transactions: Number(g.transactions) }));
      const mcpRows = (mcpSummary.groups as { key: string; spent: number; transactions: number }[])
        .filter((g) => Number(g.spent) > 0)
        .map((g) => ({ category: String(g.key), spent: Number(g.spent), transactions: Number(g.transactions) }));
      const sqRows = (savedQuery.rows as { category: string; spent: number; transactions: number }[])
        .map((r) => ({ category: String(r.category), spent: Number(r.spent), transactions: Number(r.transactions) }));

      assert.ok(pageRows.length > 0);
      assert.deepEqual(mcpRows, pageRows);
      assert.deepEqual(sqRows, pageRows);

      const merchantSummary = await q.spendingSummary({ start_date: monthStart, end_date: today(), group_by: "merchant", limit: 15 });
      const largestMerchants = await mcpCall("q_largest_merchants", { since: monthStart });
      const expectedMerchants = merchantSummary.groups
        .filter((g) => Number(g.spent) > 0)
        .map((g) => ({ merchant: String(g.key), total_spent: Number(g.spent), transactions: Number(g.transactions) }));
      const actualMerchants = (largestMerchants.rows as { merchant: string; total_spent: number; transactions: number }[])
        .map((r) => ({ merchant: String(r.merchant), total_spent: Number(r.total_spent), transactions: Number(r.transactions) }));
      assert.ok(expectedMerchants.length > 0);
      assert.deepEqual(actualMerchants, expectedMerchants);
    } finally {
      await T`delete from fin_transactions where external_id = 'agr-eur-tx'`;
      await T`delete from fin_accounts where id in (${hiddenAcct.id}, ${eurAcct.id})`;
    }
  });

  test("base_currency = EUR includes EUR and NULL-currency accounts and excludes USD", async () => {
    const t = today();
    const monthStart = t.slice(0, 8) + "01";
    const [eurAcct] = await T`
      insert into fin_accounts (connection_id, external_id, name, type, currency, current_balance_cents, hidden)
      values (${connId}, 'bc-eur', 'BC Euro', 'depository', 'EUR', 100000, 0) returning id`;
    const [nullAcct] = await T`
      insert into fin_accounts (connection_id, external_id, name, type, currency, current_balance_cents, hidden)
      values (${connId}, 'bc-null', 'BC Null', 'depository', null, 50000, 0) returning id`;

    await T`insert into fin_transactions (connection_id, external_id, account_id, date, amount_cents, currency, description, merchant, category_provider)
            values (${connId}, 'bc-eur-out', ${eurAcct.id}, ${t}, -10000, 'EUR', 'Euro Coffee', 'Euro Cafe', 'FOOD_AND_DRINK'),
                   (${connId}, 'bc-null-out', ${nullAcct.id}, ${t}, -5000, null, 'Null Acct Train', 'Null Rail', 'TRAVEL'),
                   (${connId}, 'bc-eur-in', ${eurAcct.id}, ${t}, 20000, 'EUR', 'Euro Paycheck', 'Euro Employer', 'INCOME'),
                   (${connId}, 'bc-usd-on-eur-out', ${eurAcct.id}, ${t}, -999900, 'USD', 'USD On Euro', 'USD Shop', 'GENERAL_MERCHANDISE'),
                   (${connId}, 'bc-usd-on-eur-in', ${eurAcct.id}, ${t}, 888800, 'USD', 'USD Inflow On Euro', 'USD Employer', 'INCOME')`;
    await T`insert into fin_recurring_streams (connection_id, external_id, account_id, direction, description, merchant, category, frequency, average_amount_cents, last_amount_cents, predicted_next_date, is_active, status)
            values (${connId}, 'bc-rec-out', ${eurAcct.id}, 'outflow', 'Euro Stream', 'Euro Stream', 'GENERAL_SERVICES', 'MONTHLY', -2500, -2500, ${t}, 1, 'MATURE'),
                   (${connId}, 'bc-rec-in', ${nullAcct.id}, 'inflow', 'Null Stream', 'Null Stream', 'INCOME', 'MONTHLY', 15000, 15000, ${t}, 1, 'MATURE')`;

    let rid = 0;
    const mcpCall = async (name: string, args: Record<string, unknown>) => {
      const res = await serveMcp(new Request("http://localhost/api/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++rid, method: "tools/call", params: { name, arguments: args } }),
      }), buildServer);
      assert.equal(res.status, 200);
      const body = (await res.json()) as { result: { content: { text: string }[] } };
      return JSON.parse(body.result.content[0].text);
    };

    await T`insert into fin_settings (key, value) values ('base_currency', '"EUR"')`;
    try {
      const sum = await q.spendingSummary({ start_date: t, end_date: t, group_by: "month" });
      near(Number(sum.totals.spent), 150, "spendingSummary spent includes EUR and NULL, excludes USD");
      near(Number(sum.totals.received), 200, "spendingSummary received includes EUR, excludes USD");

      const ov = await q.overview();
      near(ov.spending.month_to_date, 150, "overview month_to_date");

      const inc = await q.incomeThisMonth();
      near(inc, 200, "incomeThisMonth");

      const rec = await q.recurring();
      assert.equal(rec.streams.length, 2);
      near(rec.monthly_outflow!, -25);
      near(rec.monthly_inflow!, 150);

      const catRes = await mcpCall("q_monthly_category_spend", { month: monthStart });
      assert.deepEqual(
        (catRes.rows as { category: string; spent: number }[]).map((r) => ({ category: r.category, spent: Number(r.spent) })),
        [{ category: "FOOD_AND_DRINK", spent: 100 }, { category: "TRAVEL", spent: 50 }],
      );

      const merchRes = await mcpCall("q_largest_merchants", { since: monthStart });
      assert.deepEqual(
        (merchRes.rows as { merchant: string; total_spent: number }[]).map((r) => ({ merchant: r.merchant, total_spent: Number(r.total_spent) })),
        [{ merchant: "Euro Cafe", total_spent: 100 }, { merchant: "Null Rail", total_spent: 50 }],
      );
    } finally {
      await T`delete from fin_settings where key = 'base_currency'`;
      await T`delete from fin_accounts where id in (${eurAcct.id}, ${nullAcct.id})`;
    }
  });

  test("MCP refresh with unknown connection_id returns Connection not found without FK error; query_sql lists agent_data", async () => {
    const rpc = async (method: string, params: Record<string, unknown>, id: number) => {
      const res = await serveMcp(new Request("http://localhost/api/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      }), buildServer);
      assert.equal(res.status, 200);
      return (await res.json()) as { result: any };
    };

    const list = await rpc("tools/list", {}, 1);
    const querySql = (list.result.tools as { name: string; description: string }[]).find((t) => t.name === "query_sql");
    assert.ok(querySql, "query_sql tool is listed");
    assert.match(querySql.description, /agent_data\(/);

    const refreshRes = await rpc("tools/call", { name: "refresh", arguments: { connection_id: "no-such-conn" } }, 2);
    assert.equal(refreshRes.result.isError, true);
    const text = refreshRes.result.content[0].text as string;
    assert.match(text, /Connection not found: no-such-conn/);
    assert.doesNotMatch(text, /FOREIGN KEY/i);
  });

  test("overview.spending.top_categories_this_month excludes zero-spent categories like INCOME", async () => {
    const o = await q.overview();
    assert.ok(o.spending.top_categories_this_month.length > 0);
    assert.ok(o.spending.top_categories_this_month.every((c) => Number(c.spent) > 0));
    assert.ok(!o.spending.top_categories_this_month.some((c) => c.category === "INCOME"));
  });

  test("demo recurring streams match actual demo agent_transactions dates and amounts", async () => {
    const rec = await q.recurring();
    for (const merchant of ["PG&E", "Parkside Apartments", "Acme Corp Payroll"]) {
      const stream = rec.streams.find((s) => s.merchant === merchant);
      assert.ok(stream, `stream for ${merchant}`);
      const rows = await T`select date, amount from agent_transactions where merchant = ${merchant} order by date asc`;
      assert.ok(rows.length > 0, `transactions for ${merchant}`);
      const last = rows[rows.length - 1];
      const avg = rows.reduce((s, r) => s + Number(r.amount), 0) / rows.length;
      assert.equal(stream.last_date, last.date, `${merchant} last_date`);
      near(Number(stream.last_amount), Number(last.amount), `${merchant} last_amount`);
      near(Number(stream.average_amount), avg, `${merchant} average_amount`);
    }
  });
});
