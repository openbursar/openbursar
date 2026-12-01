import type { Child } from "hono/jsx";
import type { C } from "../ctx";
import * as q from "@/lib/queries";
import { prefs } from "@/lib/settings";
import { money, moneyWhole, percent, toneOf } from "@/lib/format";
import { LineChart } from "../../ui/line-chart";
import { Card, Delta, EmptyState, PageHead } from "../../ui/ui";

const SLOT: Record<string, number> = { equity: 1, etf: 2, "mutual fund": 3, "fixed income": 4, cash: 5, cryptocurrency: 6 };
const CLASS: Record<string, string> = { equity: "Stocks", etf: "ETFs", "mutual fund": "Mutual funds", "fixed income": "Bonds", cash: "Cash", cryptocurrency: "Crypto", derivative: "Derivatives", other: "Other" };
const cls = (k: unknown) => CLASS[String(k)] ?? String(k);

export async function InvestmentsPage(_c: C) {
  const { baseCurrency: cur } = await prefs();
  const [pos, byType, hist] = await Promise.all([q.holdings(), q.holdings({ group_by: "security_type" }), q.portfolioHistory({ interval: "day" })]);
  if (!pos.rows.length) return <><PageHead title="Investments" /><EmptyState title="No investment accounts connected" body="Connect a brokerage or retirement account to see holdings and allocation." action={<a className="btn btn-primary" href="/setup">Connect account</a>} /></>;
  const series = hist.series.map((p) => ({ date: String(p.date), value: Number(p.value) }));
  const yearAgo = series.find((p) => p.date >= new Date(Date.now() - 365 * 86400_000).toISOString().slice(0, 10));
  const change = yearAgo ? Number(pos.total_value) - yearAgo.value : null;
  const total = Number(pos.total_value);
  const noBasis = pos.rows.filter((r) => r.cost_basis == null).length;

  return (
    <>
      <PageHead title="Investments" />
      <div className="grid">
        <Card label="Portfolio value" className="is-strong">
          <div className="hero">{moneyWhole(total, { currency: cur })}</div>
          {change != null && yearAgo ? <Delta text={`${moneyWhole(change, { currency: cur, sign: "always" })} (${percent((change / yearAgo.value) * 100, { sign: true })})`} tone={toneOf(change)} period="past year" /> : null}
          <div className="mt-3">{series.length >= 2 ? <LineChart series={series} label="Portfolio value" currency={cur} tone="ink" /> : <div className="chart-empty">Portfolio history starts today.</div>}</div>
          <dl className="figs n2" style={{ marginTop: 24 }}>
            <div><dt className="lab">Unrealized gain</dt><dd className={Number(pos.unrealized_gain) >= 0 ? "pos" : "neg"}>{moneyWhole(Number(pos.unrealized_gain), { currency: cur, sign: "always" })}</dd></div>
            <div><dt className="lab">Cost basis</dt><dd>{moneyWhole(Number(pos.total_cost_basis), { currency: cur })}</dd></div>
          </dl>
        </Card>
        <Card label="Allocation by asset class" className="span-12">
          <div className="alloc" role="img" aria-label={byType.rows.map((r) => `${cls(r.key)} ${percent(Number(r.allocation_pct))}`).join(", ")}>
            {byType.rows.map((r) => (
              <div key={String(r.key)} style={{ flexGrow: Number(r.value), background: `var(--chart-${SLOT[String(r.key)] ?? "other"})` }} title={`${cls(r.key)}: ${money(Number(r.value), { currency: cur })}`} />
            ))}
          </div>
          <div className="legend mt-3">{byType.rows.map((r) => <span key={String(r.key)}><i className="dot" style={{ background: `var(--chart-${SLOT[String(r.key)] ?? "other"})` }} />{cls(r.key)} <b className="num" style={{ color: "var(--text)" }}>{moneyWhole(Number(r.value), { currency: cur })}</b> <span className="muted num">({percent(Number(r.allocation_pct), { digits: 0 })})</span></span>)}</div>
        </Card>
        <Card label="Positions" flush className="span-12">
          <div className="table-wrap"><table className="tbl">
            <thead><tr><th>Name</th><th>Account</th><th className="r">Qty</th><th className="r">Price</th><th className="r">Value</th><th className="r">Gain/loss</th><th className="r">% port</th></tr></thead>
            <tbody>{pos.rows.map((r, i) => {
              const gain = r.unrealized_gain == null ? null : Number(r.unrealized_gain);
              return (
                <tr key={i}>
                  <td><b>{String(r.ticker ?? "")}</b> <span className="muted">{String(r.security ?? "")}</span></td>
                  <td className="muted">{String(r.account)}</td>
                  <td className="r num">{Number(r.quantity).toLocaleString("en-US", { maximumFractionDigits: 4 })}</td>
                  <td className="r num">{money(Number(r.price), { currency: cur })}</td>
                  <td className="r num">{money(Number(r.value), { currency: cur })}</td>
                  <td className={`r num ${gain == null ? "t-3" : gain >= 0 ? "pos" : "neg"}`}>{gain == null ? "—" : `${money(gain, { currency: cur, sign: "always" })}`}</td>
                  <td className="r num">{percent(Number(r.allocation_pct))}</td>
                </tr>
              );
            })}</tbody>
          </table></div>
          {noBasis ? <p className="help" style={{ padding: "8px 16px" }}>Excludes {noBasis} positions without cost basis from gain totals.</p> : null}
        </Card>
      </div>
    </>
  );
}
