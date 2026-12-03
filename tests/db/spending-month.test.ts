// The Spending month model: ONE definition of "typical month" (mean of the previous three calendar months that have
// spending, at least one; transfers excluded) shared by Overview and Spending, in the household timezone.
import { closeDb, resetData, seedDemo, startDb, T, W } from "../helpers/db";
import { test, describe, before, after, mock } from "node:test";
import assert from "node:assert/strict";
import * as q from "../../lib/queries";

let acct = "", conn = "";
let n = 0;
const tx = (date: string, dollars: number, o: { transfer?: boolean } = {}) =>
  W`insert into fin_transactions (connection_id, external_id, account_id, date, amount_cents, currency, description, category_provider, is_transfer)
    values (${conn}, ${"sm-" + ++n}, ${acct}, ${date}, ${Math.round(dollars * -100)}, 'USD', 'T', 'FOOD_AND_DRINK', ${o.transfer ? 1 : 0})`;
const clear = () => W`delete from fin_transactions`;
const setTz = async (tz: string | null) => {
  await W`delete from fin_settings where key = 'timezone'`;
  if (tz) await W`insert into fin_settings (key, value) values ('timezone', ${JSON.stringify(tz)})`;
};
/** Run `fn` with "now" frozen (Date only; timers stay real). */
const at = async <T>(iso: string, fn: () => Promise<T>): Promise<T> => {
  mock.timers.enable({ apis: ["Date"], now: new Date(iso) });
  try { return await fn(); } finally { mock.timers.reset(); }
};
const NOW = "2026-12-15T18:00:00Z";

before(async () => {
  await startDb();
  await resetData();
  conn = (await seedDemo()).id;
  const [a] = await T`select id from fin_accounts where connection_id = ${conn} limit 1`;
  acct = String(a.id);
});
after(closeDb);

/** Every typical figure the app can show for the current month, from every entry point. */
async function figures() {
  const [ov, pace, tm, dec] = await Promise.all([q.overview(), q.spendingPace(), q.typicalMonth(), q.spendingPace("2026-12")]);
  return {
    overview: ov.spending.avg_monthly_last_3,
    pace: pace.typicalAverage,
    paceEnd: pace.hasTypical ? pace.typical[30].value : null,
    helper: tm.average == null ? null : Math.round(tm.average * 100) / 100,
    steppedCurrent: dec.typicalAverage,
    count: [pace.typicalCount, tm.count],
    hasTypical: pace.hasTypical,
  };
}

describe("typical month: one definition everywhere", () => {
  const cases: [string, [string, number][], number | null, number][] = [
    ["0 earlier months", [["2026-12-05", 80]], null, 0],
    ["1 earlier month", [["2026-12-05", 80], ["2026-11-10", 300]], 300, 1],
    ["2 earlier months", [["2026-12-05", 80], ["2026-10-10", 100], ["2026-11-10", 300]], 200, 2],
    ["3 earlier months", [["2026-12-05", 80], ["2026-09-20", 90], ["2026-10-10", 150], ["2026-11-10", 300]], 180, 3],
    ["a gap month and an older month outside the window", [["2026-12-05", 80], ["2026-08-30", 999], ["2026-09-20", 90], ["2026-11-10", 300]], 195, 2],
  ];
  for (const [name, rows, want, count] of cases) {
    test(`${name}: Overview and Spending agree`, async () => {
      await clear();
      for (const [d, v] of rows) await tx(d, v);
      const f = await at(NOW, figures);
      assert.equal(f.overview, want, "overview().avg_monthly_last_3");
      assert.equal(f.pace, want, "spendingPace().typicalAverage");
      assert.equal(f.helper, want, "typicalMonth().average");
      assert.equal(f.steppedCurrent, want, "spendingPace(current month)");
      assert.equal(f.paceEnd, want, "the typical curve ends at the typical month total");
      assert.deepEqual(f.count, [count, count]);
      assert.equal(f.hasTypical, count > 0);
    });
  }

  test("transfers do not make a month a month with spending", async () => {
    await clear();
    await tx("2026-12-05", 80);
    await tx("2026-10-10", 5000, { transfer: true });
    await tx("2026-11-10", 300);
    const f = await at(NOW, figures);
    assert.deepEqual([f.overview, f.pace, f.helper, f.count], [300, 300, 300, [1, 1]]);
  });

  test("the typical curve is the mean of cumulative spend by day over the months used, not over three", async () => {
    await clear();
    await tx("2026-11-02", 100);
    await tx("2026-11-20", 200);
    const pace = await at(NOW, () => q.spendingPace());
    assert.equal(pace.typicalCount, 1);
    assert.equal(pace.typical[0].value, 0);
    assert.equal(pace.typical[1].value, 100);
    assert.equal(pace.typical[19].value, 300);
    assert.equal(pace.typical[30].value, 300);
  });

  test("a stepped-back finished month: the whole month against the three months before it", async () => {
    await clear();
    await tx("2026-12-05", 50);
    await tx("2026-11-12", 200);
    await tx("2026-11-30", 40);
    await tx("2026-10-10", 300);
    await tx("2026-09-10", 90);
    await tx("2026-08-10", 150);
    await tx("2026-07-10", 7777); // outside Nov's window
    const [nov, tm] = await at(NOW, () => Promise.all([q.spendingPace("2026-11"), q.typicalMonth("2026-11")]));
    assert.equal(nov.isCurrent, false);
    assert.equal(nov.day, 30);
    assert.equal(nov.current.length, 30);
    assert.equal(nov.current[29].value, 240, "the whole of November, not December");
    assert.deepEqual(nov.typicalMonths, ["2026-08", "2026-09", "2026-10"]);
    assert.equal(nov.typicalAverage, 180);
    assert.equal(tm.average, 180);
    // per-category typical over the same window, held to day 12 for a month in progress
    const { upto: sums } = await q.typicalByCategory("2026-11");
    assert.equal(sums.get("FOOD_AND_DRINK"), 540);
    assert.equal((await q.typicalByCategory("2026-11", 10)).upto.get("FOOD_AND_DRINK"), 540, "days 1..10 include the spend on the 10th");
    assert.equal((await q.typicalByCategory("2026-11", 9)).upto.get("FOOD_AND_DRINK") ?? 0, 0, "days 1..9 of Aug, Sep, Oct have no spend");
    assert.equal((await q.typicalByCategory("2026-11", 9)).window.get("FOOD_AND_DRINK"), 540, "but the uncapped window sum still has it, so it is not New");
  });

  test("month boundaries are household-local: just after midnight UTC on Dec 1 it is still November in Los Angeles", async () => {
    await clear();
    await tx("2026-08-10", 90);
    await tx("2026-09-10", 150);
    await tx("2026-10-10", 300);
    await tx("2026-11-10", 600);
    const instant = "2026-12-01T03:00:00Z";
    try {
      await setTz("UTC");
      const utc = await at(instant, async () => ({ today: await q.localToday(), tm: await q.typicalMonth(), pace: await q.spendingPace(), ov: await q.overview() }));
      assert.equal(utc.today, "2026-12-01");
      assert.deepEqual(utc.tm.months, ["2026-09", "2026-10", "2026-11"]);
      assert.equal(utc.pace.typicalAverage, 350);
      assert.equal(utc.ov.spending.avg_monthly_last_3, 350);

      await setTz("America/Los_Angeles");
      const la = await at(instant, async () => ({ today: await q.localToday(), tm: await q.typicalMonth(), pace: await q.spendingPace(), ov: await q.overview() }));
      assert.equal(la.today, "2026-11-30");
      assert.deepEqual(la.tm.months, ["2026-08", "2026-09", "2026-10"]);
      assert.equal(la.pace.typicalAverage, 180);
      assert.equal(la.ov.spending.avg_monthly_last_3, 180);
      assert.equal(la.pace.day, 30);
    } finally {
      await setTz(null);
    }
  });
});

describe("earliest spending month", () => {
  test("is the first month with any spending, transfers and income excluded", async () => {
    await clear();
    assert.equal(await q.earliestSpendingMonth(), null);
    await tx("2026-03-02", -50); // income
    await tx("2026-01-09", 25, { transfer: true });
    await tx("2026-02-01", -100); // income
    await tx("2026-05-20", 40);
    assert.equal(await q.earliestSpendingMonth(), "2026-05", "income and transfers do not count");
    await tx("2026-04-04", 30);
    assert.equal(await q.earliestSpendingMonth(), "2026-04");
  });
});
