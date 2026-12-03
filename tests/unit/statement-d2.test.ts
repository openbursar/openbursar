import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { ColumnChart } from "../../src/ui/column-chart";
import { buildXAxisTicks, formatAxisTicks, LineChart } from "../../src/ui/line-chart";
import { formatGainLoss, formatSpendingDelta, heroSizeClass, monthSlot, summarizePortfolioTotals } from "../../src/ui/ui";

describe("heroSizeClass", () => {
  test("returns empty string for <= 6 integer digits and compact forms", () => {
    assert.equal(heroSizeClass("$0"), "");
    assert.equal(heroSizeClass("$284,615"), "");
    assert.equal(heroSizeClass("$999,999"), "");
    assert.equal(heroSizeClass("−$999,999"), "");
    assert.equal(heroSizeClass("$999,999.99"), "");
    assert.equal(heroSizeClass("$12.3M"), "");
  });

  test("returns is-7 for 7 integer digits", () => {
    assert.equal(heroSizeClass("$1,000,000"), "is-7");
    assert.equal(heroSizeClass("−$9,876,543"), "is-7");
    assert.equal(heroSizeClass("$1,234,567.89"), "is-7");
  });

  test("returns is-8 for 8 or more integer digits", () => {
    assert.equal(heroSizeClass("$10,000,000"), "is-8");
    assert.equal(heroSizeClass("−$12,345,678"), "is-8");
    assert.equal(heroSizeClass("$100,000,000.00"), "is-8");
  });
});

describe("formatSpendingDelta", () => {
  test("formats values rounding to zero as No change with neutral tone", () => {
    assert.deepEqual(formatSpendingDelta(0), { text: "No change", tone: "neutral" });
    assert.deepEqual(formatSpendingDelta(0.4), { text: "No change", tone: "neutral" });
    assert.deepEqual(formatSpendingDelta(-0.4), { text: "No change", tone: "neutral" });
  });

  test("formats non-zero positive and negative deltas with spending tone", () => {
    assert.deepEqual(formatSpendingDelta(54), { text: "+$54", tone: "negative" });
    assert.deepEqual(formatSpendingDelta(-363), { text: "−$363", tone: "positive" });
  });
});

describe("formatGainLoss", () => {
  test("formats null as em-dash with neutral tone", () => {
    const res = formatGainLoss(null);
    assert.equal(res.text, "—");
    assert.equal(res.tone, "neutral");
    assert.equal(res.sign, "auto");
  });

  test("formats cent-level zero and near-zero as neutral with no sign", () => {
    for (const v of [0, 0.001, -0.001]) {
      const res = formatGainLoss(v);
      assert.equal(res.text, "$0.00");
      assert.equal(res.tone, "neutral");
      assert.equal(res.sign, "auto");
      assert.equal(res.parts.sign, "");
    }
  });

  test("formats whole-dollar zero and near-zero as neutral with no sign", () => {
    for (const v of [0, 0.4, -0.4]) {
      const res = formatGainLoss(v, { whole: true });
      assert.equal(res.text, "$0");
      assert.equal(res.tone, "neutral");
      assert.equal(res.sign, "auto");
    }
  });

  test("formats positive and negative gains with sign and tone", () => {
    const pos = formatGainLoss(123.45);
    assert.equal(pos.text, "+$123.45");
    assert.equal(pos.tone, "positive");
    assert.equal(pos.sign, "always");

    const neg = formatGainLoss(-123.45);
    assert.equal(neg.text, "−$123.45");
    assert.equal(neg.tone, "negative");
    assert.equal(neg.sign, "always");
  });
});

describe("LineChart early-month direct label", () => {
  const monthCompare = Array.from({ length: 30 }, (_, i) => ({
    date: `2026-12-${String(i + 1).padStart(2, "0")}`,
    value: (i + 1) * 100,
  }));

  test("adds is-above when last point is in the first fifth (x <= 20)", () => {
    const html = String(
      LineChart({
        label: "This month",
        series: [
          { date: "2026-12-01", value: 120 },
          { date: "2026-12-02", value: 340 },
        ],
        compare: { name: "Typical", points: monthCompare },
      }),
    );
    assert.ok(html.includes('class="direct is-above"'));
  });

  test("omits is-above when last point is past the first fifth (x > 20)", () => {
    const html = String(
      LineChart({
        label: "This month",
        series: monthCompare.slice(0, 15),
        compare: { name: "Typical", points: monthCompare },
      }),
    );
    assert.ok(html.includes('class="direct"'));
    assert.ok(!html.includes('class="direct is-above"'));
  });
});

describe("LineChart axis tick precision and distinct x-axis labels", () => {
  test("formatAxisTicks picks precision from tick step on narrow million-dollar bands", () => {
    assert.deepEqual(
      formatAxisTicks([2_580_000, 2_600_000, 2_620_000, 2_640_000], { currency: "USD" }),
      ["$2.58M", "$2.60M", "$2.62M", "$2.64M"],
    );
    assert.deepEqual(
      formatAxisTicks([2_590_000, 2_595_000, 2_600_000, 2_605_000, 2_610_000], { currency: "USD" }),
      ["$2.590M", "$2.595M", "$2.600M", "$2.605M", "$2.610M"],
    );
    // Ultra-narrow step (< 0.001M) falls back to full currency so every tick differs cleanly
    assert.deepEqual(
      formatAxisTicks([2_600_100, 2_600_200, 2_600_300, 2_600_400], { currency: "USD" }),
      ["$2,600,100", "$2,600,200", "$2,600,300", "$2,600,400"],
    );
    // Wide bands stay concise
    assert.deepEqual(
      formatAxisTicks([0, 50_000, 100_000, 150_000], { currency: "USD" }),
      ["$0", "$50K", "$100K", "$150K"],
    );
    assert.deepEqual(
      formatAxisTicks([0, 2_000, 4_000, 6_000], { currency: "USD" }),
      ["$0", "$2,000", "$4,000", "$6,000"],
    );
    // Narrow percent ranges increase decimal precision instead of repeating
    assert.deepEqual(
      formatAxisTicks([0, 0.25, 0.5, 0.75], { format: "percent" }),
      ["0.00%", "+0.25%", "+0.50%", "+0.75%"],
    );
  });

  test("buildXAxisTicks uses day labels on same-month spans and never repeats a label", () => {
    const decDays = Array.from({ length: 15 }, (_, i) => `2026-12-${String(i + 1).padStart(2, "0")}`);
    const ticks = buildXAxisTicks(decDays, { xDays: false, xTicks: 6 });
    assert.deepEqual(
      ticks.map((t) => t.label),
      ["Dec 1", "Dec 4", "Dec 7", "Dec 9", "Dec 12", "Dec 15"],
    );

    // Cross-year 13-month span disambiguates colliding December labels instead of repeating "Dec"
    const yearMonths = [
      "2025-12-01", "2026-02-01", "2026-04-01", "2026-06-01", "2026-08-01", "2026-12-01",
    ];
    const yrTicks = buildXAxisTicks(yearMonths, { xDays: false, xTicks: 6 });
    assert.deepEqual(
      yrTicks.map((t) => t.label),
      ["Dec ’25", "Feb", "Apr", "Jun", "Aug", "Dec ’26"],
    );

    // Duplicate dates never print the same x-axis label twice
    const dupDates = ["2026-12-03", "2026-12-03", "2026-12-03"];
    assert.deepEqual(
      buildXAxisTicks(dupDates, { xDays: false, xTicks: 6 }).map((t) => t.label),
      ["Dec 3"],
    );
  });

  test("LineChart renders distinct y-axis ticks and day x-axis labels for a narrow short-range net worth series", () => {
    const html = String(
      LineChart({
        label: "Net worth",
        currency: "USD",
        xDays: false,
        series: [
          { date: "2026-12-01", value: 2_582_000 },
          { date: "2026-12-05", value: 2_598_000 },
          { date: "2026-12-08", value: 2_611_000 },
          { date: "2026-12-12", value: 2_604_000 },
          { date: "2026-12-15", value: 2_628_000 },
        ],
      }),
    );

    const yBlock = html.match(/<div class="chart-y auto">([\s\S]*?)<\/div>/)?.[1] ?? "";
    const yLabels = [...yBlock.matchAll(/<span style="top:[^"]+">([^<]+)<\/span>/g)].map((m) => m[1]);
    assert.ok(yLabels.length >= 3, `expected >= 3 y ticks, got ${yLabels.length}`);
    assert.equal(new Set(yLabels).size, yLabels.length, `duplicate y labels: ${yLabels.join(", ")}`);
    assert.ok(yLabels.includes("$2.58M") && yLabels.includes("$2.60M") && yLabels.includes("$2.62M"));

    const xBlock = html.match(/<div class="chart-x thin">([\s\S]*?)<\/div>/)?.[1] ?? "";
    const xLabels = [...xBlock.matchAll(/<span style="left:[^"]+">([^<]+)<\/span>/g)].map((m) => m[1]);
    assert.deepEqual(xLabels, ["Dec 1", "Dec 5", "Dec 8", "Dec 12", "Dec 15"]);
  });

  test("LineChart pads a flat non-zero money series into clean distinct round ticks", () => {
    const html = String(
      LineChart({
        label: "Net worth",
        currency: "USD",
        series: [
          { date: "2026-12-01", value: 2_600_000 },
          { date: "2026-12-02", value: 2_600_000 },
          { date: "2026-12-03", value: 2_600_000 },
        ],
      }),
    );
    const yBlock = html.match(/<div class="chart-y auto">([\s\S]*?)<\/div>/)?.[1] ?? "";
    const yLabels = [...yBlock.matchAll(/<span style="top:[^"]+">([^<]+)<\/span>/g)].map((m) => m[1]);
    assert.equal(new Set(yLabels).size, yLabels.length);
    assert.ok(yLabels.includes("$2.60M"), `expected $2.60M in ${yLabels.join(", ")}`);
  });
});

describe("ColumnChart modes", () => {
  test("supports dual-series cashflow mode with sr-only table outside role=img", () => {
    const html = String(
      ColumnChart({
        label: "Cash flow",
        groups: [
          { label: "Oct", income: 8650, spending: 4205 },
          { label: "Nov", income: 8650, spending: 3842 },
        ],
      }),
    );
    assert.ok(html.includes('role="img"'));
    assert.ok(html.includes("col-bar-in"));
    assert.ok(html.includes("col-bar-out"));
    assert.ok(html.indexOf("sr-only") > html.indexOf('role="img"'));
    assert.ok(html.includes("<th>Income</th><th>Spending</th>"));
  });

  test("supports single-series spending mode with dimBefore and sr-only table outside role=img", () => {
    const html = String(
      ColumnChart({
        label: "Monthly spending",
        mode: "spending",
        dimBefore: 1,
        groups: [
          { label: "Oct", spending: 4205 },
          { label: "Nov", spending: 3842 },
        ],
      }),
    );
    assert.ok(html.includes("col-chart-spending"));
    assert.ok(!html.includes("col-bar-in"));
    assert.ok(html.includes("col-bar col-bar-out is-dim"));
    assert.ok(!html.includes("<th>Income</th>"));
    assert.ok(html.includes("<th>Period</th><th>Spending</th>"));
    assert.ok(html.indexOf("sr-only") > html.indexOf('role="img"'));
  });
});

describe("summarizePortfolioTotals", () => {
  test("excludes positions with null cost_basis and unrealized_gain from totals", () => {
    const res = summarizePortfolioTotals([
      { cost_basis: 1000, unrealized_gain: 250.5 },
      { cost_basis: null, unrealized_gain: null },
      { cost_basis: 2000, unrealized_gain: -50.5 },
    ]);
    assert.deepEqual(res, { totalCostBasis: 3000, unrealizedGain: 200, noBasisCount: 1 });
  });

  test("returns null totals when no positions have cost basis or gain", () => {
    const res = summarizePortfolioTotals([
      { cost_basis: null, unrealized_gain: null },
      { cost_basis: null, unrealized_gain: null },
    ]);
    assert.deepEqual(res, { totalCostBasis: null, unrealizedGain: null, noBasisCount: 2 });
    assert.equal(formatGainLoss(res.unrealizedGain).text, "—");
  });
});

describe("monthSlot", () => {
  test("computes UTC month key, start date, and short label across year boundaries", () => {
    assert.deepEqual(monthSlot("2026-01-15", -1), { ym: "2025-12", start: "2025-12-01", label: "Dec" });
    assert.deepEqual(monthSlot("2026-01-15", 0), { ym: "2026-01", start: "2026-01-01", label: "Jan" });
  });
});
