import { getCloudflareContext } from "@opennextjs/cloudflare";
import { cookies } from "next/headers";

export const dynamic = "force-dynamic";

export default async function Home() {
  const { env } = getCloudflareContext();
  const jar = await cookies(); // proves cookies() works on Workers
  const t0 = Date.now();
  const [nw, cats, accts] = await env.DB.batch<Record<string, unknown>>([
    env.DB.prepare("select date, assets, liabilities, net_worth from agent_net_worth_daily order by date desc limit 1"),
    env.DB.prepare(`select category, round(sum(-amount),2) as spent from agent_transactions where amount < 0 and not is_transfer
      and date >= date((select max(date) from agent_transactions), '-30 days') group by category order by spent desc limit 6`),
    env.DB.prepare("select institution, name, type, current_balance from agent_accounts order by type, name"),
  ]);
  const n = nw.results[0] as { date: string; net_worth: number; assets: number; liabilities: number } | undefined;
  return (
    <main>
      <h1>OpenBursar on Cloudflare (spike)</h1>
      {!n ? <p>No data yet. POST /api/spike/sync to load the demo data.</p> : (
        <>
          <h2>Net worth {n.date}: ${Math.round(n.net_worth).toLocaleString("en-US")}</h2>
          <p>Assets ${Math.round(n.assets).toLocaleString("en-US")} / liabilities ${Math.round(n.liabilities).toLocaleString("en-US")}</p>
          <h3>Top spending, last 30 days</h3>
          <ul>{cats.results.map((c) => <li key={String(c.category)}>{String(c.category)}: ${String(c.spent)}</li>)}</ul>
          <h3>Accounts</h3>
          <table><tbody>{accts.results.map((a, i) => (
            <tr key={i}><td>{String(a.institution)}</td><td>{String(a.name)}</td><td>{String(a.type)}</td><td style={{ textAlign: "right" }}>{String(a.current_balance)}</td></tr>))}</tbody></table>
        </>
      )}
      <p style={{ color: "#888" }}>cookies(): {jar.getAll().length} cookie(s). D1 batch {Date.now() - t0} ms.</p>
    </main>
  );
}
