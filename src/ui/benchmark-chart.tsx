import type { BenchmarkSeries } from "@/lib/benchmark";
import { percent } from "@/lib/format";
import type { PortfolioReturnResult } from "@/lib/portfolio-return";
import { PortfolioCompareToggle } from "../islands/benchmark-toggle";
import { alignBenchmarkComparison } from "./benchmark";
import { LineChart, type Pt } from "./line-chart";

const MONTH_YEAR_FMT = new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: "UTC" });

export function formatSinceMonth(isoDate: string): string | null {
  const d = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  return MONTH_YEAR_FMT.format(d);
}

export function InvestmentsChart({
  series,
  currency,
  bench,
  portfolioReturn,
}: {
  series: Pt[];
  currency: string;
  bench: BenchmarkSeries | null;
  portfolioReturn?: PortfolioReturnResult | null;
}) {
  if (series.length < 2) {
    return (
      <div className="hero-chart">
        <div className="chart-empty">Portfolio history starts today.</div>
      </div>
    );
  }

  if (bench?.reason === "disabled") {
    return (
      <div className="hero-chart">
        <LineChart series={series} label="Portfolio value" currency={currency} height={200} tone="ink" />
      </div>
    );
  }

  const activeReturn = portfolioReturn && portfolioReturn.points.length >= 2 ? portfolioReturn : null;
  const portfolioSource = activeReturn ? activeReturn.points : series;
  const aligned = bench?.available ? alignBenchmarkComparison(portfolioSource, bench.points) : null;
  if (!bench?.available || !aligned) {
    return (
      <div className="hero-chart">
        <LineChart series={series} label="Portfolio value" currency={currency} height={200} tone="ink" />
        <p className="iv-note">Index comparison is unavailable right now.</p>
      </div>
    );
  }

  const defaultCompareOn = activeReturn?.mode === "twr";
  const portfolioSeriesLabel =
    defaultCompareOn ? "Portfolio, time-weighted return" : "Portfolio value, includes deposits";
  const startMonth = formatSinceMonth(aligned.portfolio[0].date);

  return (
    <div className="hero-chart" data-compare-root="">
      <div data-compare-panel="compare" hidden={!defaultCompareOn}>
        <LineChart
          series={aligned.portfolio}
          compare={{ name: bench.label, points: aligned.benchmark }}
          label={portfolioSeriesLabel}
          currency={currency}
          height={200}
          tone="ink"
          format="percent"
        />
      </div>
      <div data-compare-panel="value" hidden={defaultCompareOn}>
        <LineChart series={series} label="Portfolio value" currency={currency} height={200} tone="ink" />
      </div>
      <div className="iv-legend">
        <p className="iv-leg" data-compare-only="" hidden={!defaultCompareOn}>
          <span>
            <i className="iv-k" aria-hidden="true" />
            {portfolioSeriesLabel} <b>{percent(aligned.portfolioPct, { sign: true, digits: 1 })}</b>
          </span>
          <span>
            <i className="iv-k is-idx" aria-hidden="true" />
            {bench.label} <b>{percent(aligned.benchmarkPct, { sign: true, digits: 1 })}</b>
          </span>
          {startMonth ? <span className="iv-period">since {startMonth}</span> : null}
        </p>
        <PortfolioCompareToggle defaultOn={defaultCompareOn} />
      </div>
      {activeReturn?.warnings?.length ? (
        <div className="iv-warn" data-compare-only="" hidden={!defaultCompareOn}>
          {activeReturn.warnings.map((w, i) => (
            <p key={i}>{w}</p>
          ))}
        </div>
      ) : null}
      <p className="iv-attr" data-compare-only="" hidden={!defaultCompareOn}>{bench.attribution}</p>
    </div>
  );
}
