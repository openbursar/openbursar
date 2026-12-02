// Server-rendered column chart for monthly cash flow or single-series spending (Statement D1/D2).
import { niceTicks, toPct } from "@/lib/charts";
import { moneyAxis, moneyWhole } from "@/lib/format";

export type ColumnGroup = { label: string; income?: number; spending: number };

export function ColumnChart({
  groups,
  currency = "USD",
  label,
  height = 180,
  mode = "cashflow",
  dimBefore,
}: {
  groups: ColumnGroup[];
  currency?: string;
  label: string;
  height?: number;
  mode?: "cashflow" | "spending";
  dimBefore?: number;
}) {
  const isSpending = mode === "spending";
  const maxVal = Math.max(0, ...groups.flatMap((g) => (isSpending ? [g.spending] : [g.income ?? 0, g.spending])));
  const { ticks, lo, hi } = niceTicks(0, maxVal, { fromZero: true });
  const y = (v: number) => 100 - toPct(v, lo, hi);
  const totalIn = groups.reduce((s, g) => s + (g.income ?? 0), 0);
  const totalOut = groups.reduce((s, g) => s + g.spending, 0);
  const aria = groups.length
    ? isSpending
      ? `${label}: ${groups.length} periods, total spending ${moneyWhole(totalOut, { currency })}`
      : `${label}: ${groups.length} periods, total income ${moneyWhole(totalIn, { currency })}, total spending ${moneyWhole(totalOut, { currency })}`
    : label;

  return (
    <figure className={`col-chart${isSpending ? " col-chart-spending" : ""}`} style={{ "--chart-h": `${height}px` } as Record<string, string>}>
      {!isSpending ? (
        <div className="legend">
          <span><i className="col-key col-key-in" aria-hidden="true" />Income</span>
          <span><i className="col-key col-key-out" aria-hidden="true" />Spending</span>
        </div>
      ) : null}
      <div className="chart" role="img" aria-label={aria}>
        <div className={`chart-y ${Math.abs(hi) >= 10_000 ? "narrow" : ""}`}>
          {ticks.map((t) => <span key={t} style={{ top: `${y(t)}%` }}>{moneyAxis(t, hi, currency)}</span>)}
        </div>
        <div className="chart-plot col-plot">
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            <g className="gridlines">
              {ticks.filter((t) => t > 0).map((t) => <line key={t} x1="0" x2="100" y1={y(t)} y2={y(t)} />)}
            </g>
          </svg>
          <div className="col-groups" style={{ gridTemplateColumns: `repeat(${Math.max(groups.length, 1)}, minmax(0, 1fr))` }}>
            {groups.map((g, i) => (
              <div key={g.label} className="col-group">
                {!isSpending ? (
                  <div className="col-bar col-bar-in" style={{ height: `${toPct(g.income ?? 0, lo, hi)}%` }} title={`Income: ${moneyWhole(g.income ?? 0, { currency })}`} />
                ) : null}
                <div
                  className={`col-bar col-bar-out${dimBefore != null && i < dimBefore ? " is-dim" : ""}`}
                  style={{ height: `${toPct(g.spending, lo, hi)}%` }}
                  title={`Spending: ${moneyWhole(g.spending, { currency })}`}
                />
              </div>
            ))}
          </div>
        </div>
        <div className="col-x" style={{ gridTemplateColumns: `repeat(${Math.max(groups.length, 1)}, minmax(0, 1fr))` }}>
          {groups.map((g) => <span key={g.label}>{g.label}</span>)}
        </div>
      </div>
      <table className="sr-only">
        <caption>{label}</caption>
        <thead>
          {isSpending ? <tr><th>Period</th><th>Spending</th></tr> : <tr><th>Period</th><th>Income</th><th>Spending</th></tr>}
        </thead>
        <tbody>
          {groups.map((g) => (
            <tr key={g.label}>
              <td>{g.label}</td>
              {!isSpending ? <td>{moneyWhole(g.income ?? 0, { currency })}</td> : null}
              <td>{moneyWhole(g.spending, { currency })}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
