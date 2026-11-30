import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { niceStep, niceTicks, sampleIndexes, toPct } from "../../lib/charts";
import { CATEGORIES, categoryColor, categoryLabel } from "../../lib/categories";

describe("niceStep", () => {
  test("snaps to 1, 2, 2.5, 5 or 10 times a power of ten", () => {
    assert.equal(niceStep(100, 4), 25);
    assert.equal(niceStep(10, 5), 2);
    assert.equal(niceStep(40, 4), 10);
    assert.equal(niceStep(0.3, 3), 0.1);
    assert.equal(niceStep(1234, 4), 500);
  });
  test("a zero range does not produce a zero or NaN step", () => {
    const s = niceStep(0, 4);
    assert.ok(Number.isFinite(s) && s > 0);
  });
});

describe("niceTicks", () => {
  test("covers the range with evenly spaced round values", () => {
    const { ticks, lo, hi } = niceTicks(3, 97);
    assert.equal(lo, 0);
    assert.equal(hi, 100);
    assert.deepEqual(ticks, [0, 25, 50, 75, 100]);
  });
  test("always covers [min, max] and is evenly spaced", () => {
    for (const [min, max] of [[0, 1], [-5, 5], [1234, 98765], [-0.03, 0.07], [100000, 100500], [-1e6, 3e6], [0.1, 0.35]]) {
      const { ticks, lo, hi } = niceTicks(min, max);
      assert.ok(lo <= min && hi >= max, `[${min}, ${max}] not covered by [${lo}, ${hi}]`);
      assert.ok(ticks.length >= 2 && ticks.length <= 8, `${ticks.length} ticks for [${min}, ${max}]`);
      assert.equal(ticks[0], lo);
      assert.equal(ticks.at(-1), hi);
      const step = ticks[1] - ticks[0];
      for (let i = 1; i < ticks.length; i++) assert.ok(Math.abs(ticks[i] - ticks[i - 1] - step) < step * 1e-6);
    }
  });
  test("fromZero lowers the floor to 0 for positive data but leaves negative data alone", () => {
    assert.equal(niceTicks(40, 90, { fromZero: true }).lo, 0);
    assert.equal(niceTicks(40, 90).lo > 0, true);
    assert.ok(niceTicks(-40, 90, { fromZero: true }).lo <= -40);
  });
  test("a flat series (min === max) still yields a usable range", () => {
    const flat = niceTicks(5, 5);
    assert.ok(flat.hi > flat.lo);
    assert.ok(flat.lo <= 5 && flat.hi >= 5);
    const zero = niceTicks(0, 0, { fromZero: true });
    assert.equal(zero.lo, 0);
    assert.ok(zero.hi > 0);
  });
  test("no floating point dust in ticks", () => {
    const { ticks } = niceTicks(0, 0.7);
    for (const t of ticks) assert.equal(t, Math.round(t * 1e6) / 1e6);
  });
  test("count option changes density", () => {
    assert.ok(niceTicks(0, 100, { count: 10 }).ticks.length > niceTicks(0, 100, { count: 2 }).ticks.length);
  });
});

describe("toPct", () => {
  test("maps to 0-100 and centres a degenerate range", () => {
    assert.equal(toPct(5, 0, 10), 50);
    assert.equal(toPct(0, 0, 10), 0);
    assert.equal(toPct(10, 0, 10), 100);
    assert.equal(toPct(3, 3, 3), 50);
  });
});

describe("sampleIndexes", () => {
  test("returns every index when the series is short enough", () => {
    assert.deepEqual(sampleIndexes(0, 5), []);
    assert.deepEqual(sampleIndexes(3, 5), [0, 1, 2]);
    assert.deepEqual(sampleIndexes(5, 5), [0, 1, 2, 3, 4]);
  });
  test("includes first and last, strictly increasing, exactly n", () => {
    for (const [len, n] of [[6, 5], [100, 5], [401, 12], [13, 2], [1000, 7]]) {
      const idx = sampleIndexes(len, n);
      assert.equal(idx.length, n);
      assert.equal(idx[0], 0);
      assert.equal(idx.at(-1), len - 1);
      for (let i = 1; i < idx.length; i++) assert.ok(idx[i] > idx[i - 1], `not increasing: ${idx}`);
      for (const i of idx) assert.ok(Number.isInteger(i) && i >= 0 && i < len);
    }
  });
  test("n = 1 on a long series does not produce NaN", () => {
    const idx = sampleIndexes(10, 1);
    assert.deepEqual(idx.filter((i) => !Number.isFinite(i)), []);
  });
});

describe("categories", () => {
  test("known keys map to labels", () => {
    assert.equal(categoryLabel("FOOD_AND_DRINK"), "Food & drink");
    assert.equal(categoryLabel("RENT_AND_UTILITIES"), "Rent & utilities");
  });
  test("missing key is Uncategorized", () => {
    assert.equal(categoryLabel(null), "Uncategorized");
    assert.equal(categoryLabel(undefined), "Uncategorized");
    assert.equal(categoryLabel(""), "Uncategorized");
  });
  test("unknown keys are humanized", () => {
    assert.equal(categoryLabel("PET_SUPPLIES"), "Pet supplies");
    assert.equal(categoryLabel("X"), "X");
  });
  test("colors: numbered slot, shared 'other' slot, hollow for income/transfers", () => {
    assert.equal(categoryColor("FOOD_AND_DRINK"), "var(--chart-1)");
    assert.equal(categoryColor("LOAN_PAYMENTS"), "var(--chart-8)");
    assert.equal(categoryColor("BANK_FEES"), "var(--chart-other)");
    assert.equal(categoryColor("UNCATEGORIZED"), "var(--chart-other)");
    assert.equal(categoryColor("SOMETHING_NEW"), "var(--chart-other)");
    assert.equal(categoryColor(null), "var(--chart-other)");
    for (const k of ["INCOME", "TRANSFER_IN", "TRANSFER_OUT"]) assert.equal(categoryColor(k), null);
  });
  test("the 8 chart slots are unique and every entry has a label", () => {
    const slots = Object.values(CATEGORIES).map((c) => c.slot).filter((s): s is number => !!s);
    assert.equal(new Set(slots).size, slots.length);
    assert.deepEqual([...slots].sort(), [1, 2, 3, 4, 5, 6, 7, 8]);
    for (const c of Object.values(CATEGORIES)) assert.ok(c.label.length > 0);
  });
  test("every category the Demo provider emits has a known label", async () => {
    const { demoProvider } = await import("../../lib/providers/demo");
    const batch = await demoProvider.sync({ config: {}, today: "2026-11-30", baseUrl: "" }, { externalId: "x", cursor: null });
    const used = new Set(batch.transactions!.upsert.map((t) => t.category!));
    for (const k of used) assert.ok(k in CATEGORIES, `${k} missing from CATEGORIES`);
  });
});
