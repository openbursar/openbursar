import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseSpendingPeriod, pickTypical, shiftDateMonths, shiftMonth, spendingHref } from "../../lib/spending-period";

const TODAY = "2026-12-03";
const p = (sp: Record<string, string | undefined>, today = TODAY, earliest?: string | null) => parseSpendingPeriod(sp, today, earliest);

describe("spending period URLs", () => {
  it("defaults to the current month so far", () => {
    const r = p({});
    assert.deepEqual([r.kind, r.ym, r.isCurrent, r.start, r.end], ["month", "2026-12", true, "2026-12-01", TODAY]);
    // against the same days of last month
    assert.deepEqual([r.prevStart, r.prevEnd], ["2026-11-01", "2026-11-03"]);
  });

  it("steps back to a finished month: the whole month, against the whole of the month before", () => {
    const r = p({ period: "month", month: "2026-02" });
    assert.deepEqual([r.ym, r.isCurrent, r.start, r.end, r.prevStart, r.prevEnd], ["2026-02", false, "2026-02-01", "2026-02-28", "2026-01-01", "2026-01-31"]);
    assert.equal(p({ period: "month", month: "2024-02" }).end, "2024-02-29");
  });

  it("clamps the same-days comparison to a short previous month", () => {
    assert.equal(p({}, "2026-03-31").prevEnd, "2026-02-28");
  });

  it("falls back to the current month for anything invalid or in the future", () => {
    for (const bad of ["2027-01", "2026-13", "2026-00", "garbage", "", "2026-1", "1999-12"]) {
      const r = p({ period: "month", month: bad });
      assert.equal(r.ym, "2026-12", bad);
      assert.equal(r.isCurrent, true, bad);
    }
    assert.equal(p({ period: "weekly" }).kind, "month");
    assert.equal(p({ month: "2026-05" }).ym, "2026-12", "month without period=month is ignored");
  });

  it("a month before the first month with spending falls back to that month", () => {
    assert.equal(p({ period: "month", month: "2026-03" }, TODAY, "2026-06").ym, "2026-06");
    assert.equal(p({ period: "month", month: "2026-06" }, TODAY, "2026-06").ym, "2026-06");
    assert.equal(p({ period: "month", month: "2026-07" }, TODAY, "2026-06").ym, "2026-07");
    assert.equal(p({ period: "month", month: "2026-03" }, TODAY, null).ym, "2026-03", "no spending at all: nothing to clamp to");
    assert.equal(p({ period: "month", month: "2026-03" }, TODAY, "2027-01").ym, "2026-03", "an earliest month in the future is ignored");
  });

  it("3m and year", () => {
    const m = p({ period: "3m" });
    assert.deepEqual([m.kind, m.start, m.end, m.prevStart, m.prevEnd], ["3m", "2026-10-01", TODAY, "2026-07-01", "2026-09-03"]);
    const y = p({ period: "year" });
    assert.deepEqual([y.kind, y.start, y.end, y.prevStart, y.prevEnd], ["year", "2026-01-01", TODAY, "2025-01-01", "2025-12-03"]);
    assert.equal(p({ period: "3m", month: "2026-05" }).start, "2026-10-01", "a month param does not move 3m");
  });

  it("keeps the old ?days links working", () => {
    assert.equal(p({ days: "30" }).kind, "month");
    assert.equal(p({ days: "30" }).isCurrent, true);
    assert.equal(p({ days: "90" }).kind, "3m");
    assert.equal(p({ days: "365" }).kind, "year");
    assert.equal(p({ days: "7" }).kind, "month");
    assert.equal(p({ days: "90", period: "year" }).kind, "year", "period wins over days");
  });

  it("builds the links the tabs and stepper use", () => {
    assert.equal(spendingHref("month"), "/spending");
    assert.equal(spendingHref("month", "2026-11"), "/spending?period=month&month=2026-11");
    assert.equal(spendingHref("3m"), "/spending?period=3m");
    assert.equal(spendingHref("year"), "/spending?period=year");
  });

  it("month arithmetic", () => {
    assert.equal(shiftMonth("2026-01", -1), "2025-12");
    assert.equal(shiftMonth("2026-12", 1), "2027-01");
    assert.equal(shiftDateMonths("2026-05-31", -1), "2026-04-30");
  });
});

describe("pickTypical (the one definition)", () => {
  const m = (o: Record<string, number>) => new Map(Object.entries(o));
  it("0 earlier months with spending: no typical", () => {
    const t = pickTypical(m({ "2026-12": 500, "2026-08": 99 }), "2026-12");
    assert.deepEqual([t.count, t.average], [0, null]);
  });
  it("averages only the months that have spending, never dividing by 3 for empty ones", () => {
    assert.equal(pickTypical(m({ "2026-11": 300 }), "2026-12").average, 300);
    assert.equal(pickTypical(m({ "2026-10": 100, "2026-11": 300 }), "2026-12").average, 200);
    assert.equal(pickTypical(m({ "2026-09": 90, "2026-10": 150, "2026-11": 300 }), "2026-12").average, 180);
    assert.equal(pickTypical(m({ "2026-09": 90, "2026-11": 300 }), "2026-12").count, 2, "a gap month does not count");
  });
  it("zero-spend months (income only) do not count, and the window is three calendar months", () => {
    const t = pickTypical(m({ "2026-11": 0, "2026-10": 120, "2026-08": 999 }), "2026-12");
    assert.deepEqual([t.count, t.average, t.window], [1, 120, ["2026-09", "2026-10", "2026-11"]]);
    assert.deepEqual([t.windowStart, t.windowEnd], ["2026-09-01", "2026-11-30"]);
  });
  it("crosses a year end", () => {
    assert.deepEqual(pickTypical(m({}), "2026-01").window, ["2025-10", "2025-11", "2025-12"]);
  });
});
