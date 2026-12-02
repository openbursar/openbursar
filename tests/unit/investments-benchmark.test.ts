import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { BENCHMARK_ATTRIBUTION, BENCHMARK_LABEL, type BenchmarkSeries } from "../../lib/benchmark";
import { TWR_LABEL, VALUE_CHANGE_LABEL, type PortfolioReturnResult } from "../../lib/portfolio-return";
import { alignBenchmarkComparison } from "../../src/ui/benchmark";
import { InvestmentsChart } from "../../src/ui/benchmark-chart";
import { LineChart } from "../../src/ui/line-chart";

const esc = (s: string) => s.replace(/&/g, "&amp;");

describe("alignBenchmarkComparison", () => {
  test("aligns daily portfolio snapshots with trading-day closes using carry-forward and rebases to 0%", () => {
    const portfolio = [
      { date: "2026-01-01", value: 9_900 }, // holiday before first benchmark point -> skipped
      { date: "2026-01-02", value: 10_000 }, // Friday: first aligned point (0%)
      { date: "2026-01-03", value: 10_100 }, // Saturday: carries forward Jan 2 close (5000)
      { date: "2026-01-04", value: 10_200 }, // Sunday: carries forward Jan 2 close (5000)
      { date: "2026-01-05", value: 12_040 }, // Monday: +20.4%
    ];
    const benchmark = [
      { date: "2026-01-02", value: 5_000 },
      { date: "2026-01-05", value: 5_860 }, // +17.2%
    ];

    const aligned = alignBenchmarkComparison(portfolio, benchmark);
    assert.ok(aligned);
    assert.equal(aligned.portfolio.length, 4);
    assert.equal(aligned.benchmark.length, 4);
    assert.deepEqual(
      aligned.portfolio.map((p) => p.date),
      ["2026-01-02", "2026-01-03", "2026-01-04", "2026-01-05"],
    );
    assert.equal(aligned.portfolio[0].value, 0);
    assert.equal(aligned.benchmark[0].value, 0);
    assert.equal(aligned.portfolio[1].value, 1);
    assert.equal(aligned.benchmark[1].value, 0);
    assert.equal(aligned.portfolio[2].value, 2);
    assert.equal(aligned.benchmark[2].value, 0);
    assert.equal(aligned.portfolio[3].value, 20.4);
    assert.equal(aligned.benchmark[3].value, 17.2);
    assert.equal(aligned.portfolioPct, 20.4);
    assert.equal(aligned.benchmarkPct, 17.2);
  });

  test("returns null when fewer than 2 aligned points remain", () => {
    const portfolio = [
      { date: "2026-01-01", value: 10_000 },
      { date: "2026-01-02", value: 10_500 },
    ];
    const benchmark = [{ date: "2026-01-02", value: 5_000 }];
    assert.equal(alignBenchmarkComparison(portfolio, benchmark), null);
    assert.equal(alignBenchmarkComparison(portfolio, []), null);
    assert.equal(alignBenchmarkComparison([{ date: "2026-01-02", value: 10_000 }], benchmark), null);
  });

  test("skips non-positive starting portfolio values and returns null if < 2 positive points remain", () => {
    const bench = [
      { date: "2026-01-02", value: 5_000 },
      { date: "2026-01-05", value: 5_250 },
    ];
    assert.equal(
      alignBenchmarkComparison(
        [
          { date: "2026-01-02", value: 0 },
          { date: "2026-01-05", value: 1_000 },
        ],
        bench,
      ),
      null,
    );
    assert.equal(
      alignBenchmarkComparison(
        [
          { date: "2026-01-02", value: -500 },
          { date: "2026-01-05", value: 1_000 },
        ],
        bench,
      ),
      null,
    );
  });
});

describe("LineChart percent format", () => {
  test("renders percent axis ticks, signed percent end label & tooltips, and compare path", () => {
    const html = String(
      LineChart({
        label: "Portfolio",
        format: "percent",
        tone: "ink",
        series: [
          { date: "2026-01-02", value: 0 },
          { date: "2026-02-02", value: -3.2 },
          { date: "2026-03-02", value: 20.4 },
        ],
        compare: {
          name: BENCHMARK_LABEL,
          points: [
            { date: "2026-01-02", value: 0 },
            { date: "2026-02-02", value: -1.5 },
            { date: "2026-03-02", value: 17.2 },
          ],
        },
      }),
    );

    assert.ok(html.includes('class="chart chart-ink"'));
    assert.ok(html.includes("class=\"line line-muted\""));
    assert.ok(html.includes(">+20.4%</span>"));
    assert.ok(html.includes("+20.4%"));
    assert.ok(html.includes("−3.2%"));
    assert.ok(html.includes("0.0%"));
    assert.ok(html.includes("0%"));
    assert.ok(html.includes('aria-label="Portfolio: from 0.0% on Jan 2 to +20.4% on Mar 2"'));
  });
});

describe("InvestmentsChart states", () => {
  const portfolio = [
    { date: "2026-01-02", value: 100_000 },
    { date: "2026-02-02", value: 110_000 },
    { date: "2026-03-02", value: 120_400 },
  ];

  test("State A (disabled): omits compare line, switch, unavailable note, and attribution", () => {
    const bench: BenchmarkSeries = {
      available: false,
      reason: "disabled",
      points: [],
      label: BENCHMARK_LABEL,
      attribution: BENCHMARK_ATTRIBUTION,
    };
    const html = String(InvestmentsChart({ series: portfolio, currency: "USD", bench }));
    assert.ok(html.includes("$120,400"));
    assert.ok(!html.includes("line-muted"));
    assert.ok(!html.includes("Compare with S&amp;P 500"));
    assert.ok(!html.includes("Index comparison is unavailable right now."));
    assert.ok(!html.includes(esc(BENCHMARK_ATTRIBUTION)));
    assert.ok(!html.includes(esc(BENCHMARK_LABEL)));
  });

  test("State B (unavailable): renders unavailable note and omits compare line and switch", () => {
    const bench: BenchmarkSeries = {
      available: false,
      reason: "unavailable",
      points: [],
      label: BENCHMARK_LABEL,
      attribution: BENCHMARK_ATTRIBUTION,
    };
    const html = String(InvestmentsChart({ series: portfolio, currency: "USD", bench }));
    assert.ok(html.includes("$120,400"));
    assert.ok(html.includes("Index comparison is unavailable right now."));
    assert.ok(!html.includes("line-muted"));
    assert.ok(!html.includes("Compare with S&amp;P 500"));
    assert.ok(!html.includes(esc(BENCHMARK_ATTRIBUTION)));
  });

  test("State C (available): renders compare chart, dollar chart, verbatim label & attribution, and switch", () => {
    const bench: BenchmarkSeries = {
      available: true,
      points: [
        { date: "2026-01-02", value: 100 },
        { date: "2026-02-02", value: 108 },
        { date: "2026-03-02", value: 117.2 },
      ],
      label: BENCHMARK_LABEL,
      attribution: BENCHMARK_ATTRIBUTION,
    };
    const html = String(InvestmentsChart({ series: portfolio, currency: "USD", bench }));
    assert.ok(html.includes('<div data-compare-panel="compare" hidden="">'));
    assert.ok(html.includes('<div data-compare-panel="value">'));
    assert.ok(html.includes('<p class="iv-leg" data-compare-only="" hidden="">'));
    assert.ok(html.includes('<p class="iv-attr" data-compare-only="" hidden="">'));
    assert.ok(html.includes('aria-checked="false"'));
    assert.ok(html.includes('data-props="{&quot;defaultOn&quot;:false}"'));
    assert.ok(html.includes("line-muted"));
    assert.ok(html.includes("Portfolio value, includes deposits <b>+20.4%</b>"));
    assert.ok(!html.includes("iv-mode"));
    assert.ok(html.includes('<span class="iv-period">since Jan 2026</span>'));
    assert.ok(html.includes("+17.2%"));
    assert.ok(html.includes("$120,400"));
    assert.ok(html.includes(esc(BENCHMARK_LABEL)));
    assert.ok(html.includes(esc(BENCHMARK_ATTRIBUTION)));
    assert.ok(html.includes('<span class="iv-toggle">'));
    assert.ok(html.includes("Compare with S&amp;P 500"));
    assert.ok(html.includes('data-island="PortfolioCompareToggle"'));
  });

  const availBench: BenchmarkSeries = {
    available: true,
    points: [
      { date: "2026-01-02", value: 100 },
      { date: "2026-02-02", value: 108 },
      { date: "2026-03-02", value: 117.2 },
    ],
    label: BENCHMARK_LABEL,
    attribution: BENCHMARK_ATTRIBUTION,
  };

  test("uses portfolioReturn.points for aligned comparison and puts time-weighted return in the series name", () => {
    const portfolioReturn: PortfolioReturnResult = {
      mode: "twr",
      label: TWR_LABEL,
      points: [
        { date: "2026-01-02", value: 100 },
        { date: "2026-02-02", value: 104 },
        { date: "2026-03-02", value: 108.5 },
      ],
      excluded: [],
      warnings: [],
    };
    const html = String(InvestmentsChart({ series: portfolio, currency: "USD", bench: availBench, portfolioReturn }));
    assert.ok(html.includes('<div data-compare-panel="compare">'));
    assert.ok(html.includes('<div data-compare-panel="value" hidden="">'));
    assert.ok(html.includes('<p class="iv-leg" data-compare-only="">'));
    assert.ok(html.includes('<p class="iv-attr" data-compare-only="">'));
    assert.ok(html.includes('aria-checked="true"'));
    assert.ok(html.includes('data-props="{&quot;defaultOn&quot;:true}"'));
    assert.ok(html.includes("Portfolio, time-weighted return <b>+8.5%</b>"));
    assert.ok(!html.includes("+20.4%"));
    assert.ok(!html.includes("iv-mode"));
    assert.ok(html.includes('<span class="iv-period">since Jan 2026</span>'));
    assert.ok(!html.includes('class="iv-warn"'));
  });

  test("puts value-change measure in the series name and renders portfolioReturn.warnings when present", () => {
    const warning = "In-kind transfer in Brokerage on 2026-02-01 cannot be valued reliably; showing value change instead.";
    const portfolioReturn: PortfolioReturnResult = {
      mode: "value_change",
      label: VALUE_CHANGE_LABEL,
      points: [
        { date: "2026-01-02", value: 100 },
        { date: "2026-02-02", value: 110 },
        { date: "2026-03-02", value: 120.4 },
      ],
      excluded: [],
      warnings: [warning],
    };
    const html = String(InvestmentsChart({ series: portfolio, currency: "USD", bench: availBench, portfolioReturn }));
    assert.ok(html.includes('<div data-compare-panel="compare" hidden="">'));
    assert.ok(html.includes('<div data-compare-panel="value">'));
    assert.ok(html.includes('<p class="iv-leg" data-compare-only="" hidden="">'));
    assert.ok(html.includes('<p class="iv-attr" data-compare-only="" hidden="">'));
    assert.ok(html.includes('aria-checked="false"'));
    assert.ok(html.includes('data-props="{&quot;defaultOn&quot;:false}"'));
    assert.ok(html.includes('<span class="iv-toggle">'));
    assert.ok(html.includes("Compare with S&amp;P 500"));
    assert.ok(html.includes("Portfolio value, includes deposits <b>+20.4%</b>"));
    assert.ok(!html.includes("iv-mode"));
    assert.ok(html.includes('<span class="iv-period">since Jan 2026</span>'));
    assert.ok(html.includes('class="iv-warn" data-compare-only="" hidden=""'));
    assert.ok(html.includes(warning));
  });

  test("omits portfolioReturn label and warnings when bench.reason is disabled", () => {
    const disabledBench: BenchmarkSeries = {
      available: false,
      reason: "disabled",
      points: [],
      label: BENCHMARK_LABEL,
      attribution: BENCHMARK_ATTRIBUTION,
    };
    const warning = "1 activity item of an unrecognised kind was not counted.";
    const portfolioReturn: PortfolioReturnResult = {
      mode: "twr",
      label: TWR_LABEL,
      points: [
        { date: "2026-01-02", value: 100 },
        { date: "2026-03-02", value: 108.5 },
      ],
      excluded: [],
      warnings: [warning],
    };
    const html = String(InvestmentsChart({ series: portfolio, currency: "USD", bench: disabledBench, portfolioReturn }));
    assert.ok(html.includes("$120,400"));
    assert.ok(!html.includes("Portfolio, time-weighted return"));
    assert.ok(!html.includes("Portfolio value, includes deposits"));
    assert.ok(!html.includes("iv-period"));
    assert.ok(!html.includes(warning));
    assert.ok(!html.includes('class="iv-warn"'));
  });

  test("falls back to value-change series name and omits warnings when portfolioReturn.points has fewer than 2 points", () => {
    const warning = "In-kind transfer cannot be valued reliably.";
    const portfolioReturn: PortfolioReturnResult = {
      mode: "twr",
      label: TWR_LABEL,
      points: [{ date: "2026-01-02", value: 100 }],
      excluded: [],
      warnings: [warning],
    };
    const html = String(InvestmentsChart({ series: portfolio, currency: "USD", bench: availBench, portfolioReturn }));
    assert.ok(html.includes('<div data-compare-panel="compare" hidden="">'));
    assert.ok(html.includes('<div data-compare-panel="value">'));
    assert.ok(html.includes('aria-checked="false"'));
    assert.ok(html.includes('data-props="{&quot;defaultOn&quot;:false}"'));
    assert.ok(html.includes("Portfolio value, includes deposits <b>+20.4%</b>"));
    assert.ok(!html.includes("Portfolio, time-weighted return"));
    assert.ok(!html.includes("iv-mode"));
    assert.ok(!html.includes(warning));
    assert.ok(!html.includes('class="iv-warn"'));
  });
});
