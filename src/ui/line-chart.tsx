// Server-rendered line chart: SVG geometry in a 0–100 box, all text and dots as positioned HTML (ui-design §7).
import { niceTicks, sampleIndexes, toPct } from "@/lib/charts";
import { moneyAxis, moneyWhole, monthTick, plainDate } from "@/lib/format";

export type Pt = { date: string; value: number };

export function LineChart({ series, compare, label, height = 180, fromZero = false, currency = "USD", xDays = false, xTicks = 6, tone = "series" }: {
  series: Pt[]; compare?: { name: string; points: Pt[] }; label: string; height?: number; fromZero?: boolean; currency?: string; xDays?: boolean; xTicks?: number; tone?: "series" | "ink";
}) {
  const all = [...series.map((p) => p.value), ...(compare?.points.map((p) => p.value) ?? [])];
  const { ticks, lo, hi } = niceTicks(Math.min(...all), Math.max(...all), { fromZero });
  const n = Math.max(series.length, compare?.points.length ?? 0);
  const x = (i: number) => (n <= 1 ? 50 : (i / (n - 1)) * 100);
  const y = (v: number) => 100 - toPct(v, lo, hi);
  const path = (pts: Pt[]) => "M" + pts.map((p, i) => `${x(i).toFixed(2)} ${y(p.value).toFixed(2)}`).join("L");
  const last = series[series.length - 1];
  const xIdx = sampleIndexes(n, xTicks);
  const dates = (series.length >= (compare?.points.length ?? 0) ? series : compare!.points).map((p) => p.date);
  const keys = [label, ...(compare ? [compare.name] : [])];
  const data = dates.map((d, i) => [
    x(i), series[i] ? y(series[i].value) : null, plainDate(d),
    series[i] ? moneyWhole(series[i].value, { currency }) : "—",
    ...(compare ? [compare.points[i] ? moneyWhole(compare.points[i].value, { currency }) : "—"] : []),
  ]);
  const first = series[0], end = last;
  const aria = first && end ? `${label}: from ${moneyWhole(first.value, { currency })} on ${plainDate(first.date)} to ${moneyWhole(end.value, { currency })} on ${plainDate(end.date)}` : label;

  return (
    <figure className={tone === "ink" ? "chart chart-ink" : "chart"} style={{ "--chart-h": `${height}px` } as Record<string, string>} tabIndex={0} role="img" aria-label={aria} data-chart={JSON.stringify(data)} data-keys={JSON.stringify(keys)}>
      <div className={`chart-y ${Math.abs(hi) >= 10_000 ? "narrow" : ""}`}>
        {ticks.map((t) => <span key={t} style={{ top: `${y(t)}%` }}>{moneyAxis(t, hi, currency)}</span>)}
      </div>
      <div className="chart-plot">
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <g className="gridlines">
            {ticks.map((t) => <line key={t} x1="0" x2="100" y1={y(t)} y2={y(t)} className={t === 0 && fromZero ? "zero" : ""} />)}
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
              {moneyWhole(last.value, { currency })}
            </span>
          </>
        ) : null}
        <span className="crosshair" hidden />
        <span className="hover-dot" hidden />
        <div className="tooltip" hidden />
      </div>
      <div className="chart-x thin">
        {xIdx.map((i) => <span key={i} style={{ left: `${x(i)}%` }}>{xDays ? plainDate(dates[i]) : monthTick(dates[i])}</span>)}
      </div>
    </figure>
  );
}
