// Server-rendered line chart: SVG geometry in a 0–100 box, all text and dots as positioned HTML (ui-design §7).
import { niceTicks, sampleIndexes, toPct } from "@/lib/charts";
import { moneyWhole, monthTick, percent, plainDate } from "@/lib/format";

export type Pt = { date: string; value: number };

const LOCALE = "en-US";
const MINUS = "\u2212";
const MONTH_SHORT_FMT = new Intl.DateTimeFormat(LOCALE, { timeZone: "UTC", month: "short" });

function digitsForStep(scaledStep: number, maxDigits = 3): number | null {
  if (!Number.isFinite(scaledStep) || scaledStep <= 0) return 0;
  for (let d = 0; d <= maxDigits; d++) {
    const p = 10 ** d;
    if (scaledStep >= 1 / p - 1e-9 && Math.abs(scaledStep * p - Math.round(scaledStep * p)) < 1e-5) {
      return d;
    }
  }
  return null;
}

function compactUnit(absVal: number): number {
  if (absVal >= 1e9) return 1e9;
  if (absVal >= 1e6) return 1e6;
  if (absVal >= 1e3) return 1e3;
  return 1;
}

function formatCurrencyFull(value: number, currency: string, digits: number): string {
  const n = Math.abs(value) < 1e-9 ? 0 : value;
  const abs = new Intl.NumberFormat(LOCALE, {
    style: "currency",
    currency,
    currencyDisplay: "narrowSymbol",
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(Math.abs(n));
  return n < 0 ? MINUS + abs : abs;
}

function formatCurrencyCompact(value: number, currency: string, digits: number): string {
  const n = Math.abs(value) < 1e-9 ? 0 : value;
  const abs = new Intl.NumberFormat(LOCALE, {
    style: "currency",
    currency,
    currencyDisplay: "narrowSymbol",
    notation: "compact",
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(Math.abs(n));
  return n < 0 ? MINUS + abs : abs;
}

/**
 * Format y-axis ticks with precision chosen from the tick step so narrow bands
 * (e.g. $2.58M–$2.62M) always produce distinct, round labels.
 */
export function formatAxisTicks(
  ticks: number[],
  opts: { format?: "money" | "percent"; currency?: string } = {},
): string[] {
  const format = opts.format ?? "money";
  const currency = opts.currency ?? "USD";
  const step = ticks.length >= 2 ? Math.abs(ticks[1] - ticks[0]) : 0;

  if (format === "percent") {
    const d = digitsForStep(step, 3) ?? 2;
    return ticks.map((t) => percent(t, { sign: true, digits: d }));
  }

  const scale = ticks.reduce((m, t) => Math.max(m, Math.abs(t)), 0);
  const fullDigits = digitsForStep(step, 2) ?? 2;

  if (scale < 10_000) {
    return ticks.map((t) => formatCurrencyFull(t, currency, fullDigits));
  }

  // Use compact notation when every non-zero tick's unit can represent `step` cleanly in <= 3 decimals.
  const canCompact = ticks.every((t) => {
    if (Math.abs(t) < 1e-9) return true;
    const u = compactUnit(Math.abs(t));
    return u === 1 ? digitsForStep(step, 2) !== null : digitsForStep(step / u, 3) !== null;
  });

  if (canCompact) {
    const compactLabels = ticks.map((t) => {
      if (Math.abs(t) < 1e-9) return formatCurrencyFull(0, currency, 0);
      const u = compactUnit(Math.abs(t));
      if (u === 1) return formatCurrencyFull(t, currency, digitsForStep(step, 2) ?? 0);
      const d = digitsForStep(step / u, 3) ?? 0;
      return formatCurrencyCompact(t, currency, d);
    });
    if (new Set(compactLabels).size === ticks.length) {
      return compactLabels;
    }
  }

  return ticks.map((t) => formatCurrencyFull(t, currency, fullDigits));
}

function monthWithYear(iso: string): string {
  const d = new Date(iso.slice(0, 10) + "T00:00:00Z");
  return `${MONTH_SHORT_FMT.format(d)} \u2019${String(d.getUTCFullYear()).slice(2)}`;
}

/**
 * Build x-axis tick labels that switch to day labels when sampled ticks fall in
 * the same calendar month, disambiguate same-month collisions across years, and
 * never emit duplicate labels.
 */
export function buildXAxisTicks(
  dates: string[],
  opts: { xDays?: boolean; xTicks?: number } = {},
): { index: number; label: string }[] {
  if (!dates.length) return [];
  const idx = sampleIndexes(dates.length, opts.xTicks ?? 6);
  const sameMonthCollision = new Set(idx.map((i) => dates[i].slice(0, 7))).size < idx.length;
  const useDays = Boolean(opts.xDays) || sameMonthCollision;

  let rawLabels: string[];
  if (useDays) {
    rawLabels = idx.map((i) => plainDate(dates[i]));
  } else {
    const months = idx.map((i) => monthTick(dates[i]));
    const counts = new Map<string, number>();
    for (const m of months) counts.set(m, (counts.get(m) ?? 0) + 1);
    rawLabels = idx.map((i, pos) => (counts.get(months[pos])! > 1 ? monthWithYear(dates[i]) : months[pos]));
  }

  const seen = new Set<string>();
  const out: { index: number; label: string }[] = [];
  for (let k = 0; k < idx.length; k++) {
    const label = rawLabels[k];
    if (seen.has(label)) continue;
    seen.add(label);
    out.push({ index: idx[k], label });
  }
  return out;
}

export function LineChart({ series, compare, label, height = 180, fromZero = false, currency = "USD", xDays = false, xTicks = 6, xTicksNarrow, tone = "series", format = "money" }: {
  series: Pt[]; compare?: { name: string; points: Pt[] }; label: string; height?: number; fromZero?: boolean; currency?: string; xDays?: boolean; xTicks?: number; xTicksNarrow?: number; tone?: "series" | "ink"; format?: "money" | "percent";
}) {
  const all = [...series.map((p) => p.value), ...(compare?.points.map((p) => p.value) ?? [])];
  let minVal = all.length ? Math.min(...all) : 0;
  let maxVal = all.length ? Math.max(...all) : 1;
  if (format === "money" && !fromZero && minVal === maxVal && Math.abs(minVal) >= 100) {
    const pad = Math.abs(minVal) * 0.01;
    minVal -= pad;
    maxVal += pad;
  }
  const { ticks, lo, hi } = niceTicks(minVal, maxVal, { fromZero });
  const tickLabels = formatAxisTicks(ticks, { format, currency });
  const widestTick = tickLabels.reduce((a, b) => (b.length > a.length ? b : a), "");
  const n = Math.max(series.length, compare?.points.length ?? 0);
  const x = (i: number) => (n <= 1 ? 50 : (i / (n - 1)) * 100);
  const y = (v: number) => 100 - toPct(v, lo, hi);
  const path = (pts: Pt[]) => "M" + pts.map((p, i) => `${x(i).toFixed(2)} ${y(p.value).toFixed(2)}`).join("L");
  const last = series[series.length - 1];
  const dates = (series.length >= (compare?.points.length ?? 0) ? series : compare!.points).map((p) => p.date);
  const xTickItems = buildXAxisTicks(dates, { xDays, xTicks });
  const xTickNarrow = xTicksNarrow ? buildXAxisTicks(dates, { xDays, xTicks: xTicksNarrow }) : null;
  const keys = [label, ...(compare ? [compare.name] : [])];
  const fmtVal = (v: number) => (format === "percent" ? percent(v, { sign: true, digits: 1 }) : moneyWhole(v, { currency }));
  const data = dates.map((d, i) => [
    x(i), series[i] ? y(series[i].value) : null, plainDate(d),
    series[i] ? fmtVal(series[i].value) : "—",
    ...(compare ? [compare.points[i] ? fmtVal(compare.points[i].value) : "—"] : []),
  ]);
  const first = series[0], end = last;
  const aria = first && end ? `${label}: from ${fmtVal(first.value)} on ${plainDate(first.date)} to ${fmtVal(end.value)} on ${plainDate(end.date)}` : label;

  return (
    <figure className={tone === "ink" ? "chart chart-ink" : "chart"} style={{ "--chart-h": `${height}px` } as Record<string, string>} tabIndex={0} role="img" aria-label={aria} data-chart={JSON.stringify(data)} data-keys={JSON.stringify(keys)}>
      <div className="chart-y auto">
        <span className="chart-y-spacer" aria-hidden="true">{widestTick}</span>
        {ticks.map((t, idx) => <span key={t} style={{ top: `${y(t)}%` }}>{tickLabels[idx]}</span>)}
      </div>
      <div className="chart-plot">
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <g className="gridlines">
            {ticks.map((t) => <line key={t} x1="0" x2="100" y1={y(t)} y2={y(t)} className={t === 0 && (fromZero || format === "percent") ? "zero" : ""} />)}
          </g>
          {compare ? <path className="line line-muted" d={path(compare.points)} /> : null}
          {series.length > 1 ? <path className="line" d={path(series)} /> : null}
        </svg>
        {last ? (
          <>
            <span className="end-dot" style={{ left: `${x(series.length - 1)}%`, top: `${y(last.value)}%` }} />
            <span
              className={`direct${x(series.length - 1) <= 20 ? " is-above" : ""}`}
              style={{ left: `${x(series.length - 1)}%`, top: `${y(last.value)}%` }}
            >
              {fmtVal(last.value)}
            </span>
          </>
        ) : null}
        <span className="crosshair" hidden />
        <span className="hover-dot" hidden />
        <div className="tooltip" hidden />
      </div>
      <div className={xTickNarrow ? "chart-x thin chart-x-wide" : "chart-x thin"}>
        {xTickItems.map((t) => <span key={t.index} style={{ left: `${x(t.index)}%` }}>{t.label}</span>)}
      </div>
      {xTickNarrow ? (
        <div className="chart-x thin chart-x-narrow">
          {xTickNarrow.map((t) => <span key={t.index} style={{ left: `${x(t.index)}%` }}>{t.label}</span>)}
        </div>
      ) : null}
    </figure>
  );
}
