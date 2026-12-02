import type { Pt } from "./line-chart";

export type AlignedBenchmark = {
  portfolio: Pt[];
  benchmark: Pt[];
  portfolioPct: number;
  benchmarkPct: number;
};

const byDateAsc = (a: Pt, b: Pt) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);

function rebasePct(value: number, startValue: number): number {
  const r = Math.round(((value / startValue) - 1) * 10000) / 100;
  return r === 0 ? 0 : r;
}

/**
 * Align portfolio snapshots with benchmark closes (carrying forward the most recent
 * benchmark value on non-trading days) and rebase both series to % return from start.
 * Returns null when fewer than 2 aligned points exist or the starting portfolio value <= 0.
 */
export function alignBenchmarkComparison(portfolio: Pt[], benchmark: Pt[]): AlignedBenchmark | null {
  if (portfolio.length < 2 || benchmark.length === 0) return null;

  const portSorted = [...portfolio].sort(byDateAsc);
  const benchSorted = [...benchmark].sort(byDateAsc);

  const rawPortfolio: Pt[] = [];
  const rawBenchmark: Pt[] = [];
  let bi = 0;
  let latestBench: number | null = null;
  let startPortfolio: number | null = null;
  let startBenchmark: number | null = null;

  for (const p of portSorted) {
    while (bi < benchSorted.length && benchSorted[bi].date <= p.date) {
      const bv = benchSorted[bi].value;
      if (Number.isFinite(bv) && bv > 0) latestBench = bv;
      bi++;
    }
    if (latestBench == null || !Number.isFinite(p.value)) continue;
    if (startPortfolio == null) {
      if (p.value <= 0) continue;
      startPortfolio = p.value;
      startBenchmark = latestBench;
    }
    rawPortfolio.push({ date: p.date, value: p.value });
    rawBenchmark.push({ date: p.date, value: latestBench });
  }

  if (rawPortfolio.length < 2 || startPortfolio == null || startPortfolio <= 0 || startBenchmark == null || startBenchmark <= 0) {
    return null;
  }

  const rebasedPortfolio = rawPortfolio.map((p) => ({ date: p.date, value: rebasePct(p.value, startPortfolio!) }));
  const rebasedBenchmark = rawBenchmark.map((p) => ({ date: p.date, value: rebasePct(p.value, startBenchmark!) }));

  return {
    portfolio: rebasedPortfolio,
    benchmark: rebasedBenchmark,
    portfolioPct: rebasedPortfolio[rebasedPortfolio.length - 1].value,
    benchmarkPct: rebasedBenchmark[rebasedBenchmark.length - 1].value,
  };
}
