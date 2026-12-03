// Overview cards for saved queries with show_on_dashboard. Each runs in the read-only sandbox with its
// default parameters; a failing query shows its error in its own card and never breaks the page.
import { listSavedQueries, runSavedQuery } from "@/lib/saved-queries";
import { Card } from "./ui";
import { ResultTable } from "./result-table";

export async function DashboardQueries({ currency }: { currency: string }) {
  let list;
  try {
    list = (await listSavedQueries()).filter((q) => q.show_on_dashboard);
  } catch {
    return null;
  }
  if (!list.length) return null;
  const results = await Promise.all(list.map(async (q) => {
    try {
      return { q, ...(await runSavedQuery(q, {}, { maxRows: 20 })) };
    } catch (e) {
      return { q, error: (e as Error).message };
    }
  }));
  return (
    <div className="grid dash-q" style={{ marginTop: 16 }}>
      {results.map((r) => (
        <Card key={r.q.id} label={r.q.title} flush className="span-12"
          action={<><h2 className="desk-show">{r.q.title}</h2><a className="card-link" href="/settings#queries">Edit</a></>}>
          {"error" in r && r.error ? <p className="err" style={{ padding: "0 16px 12px" }} role="alert">{r.error}</p>
            : <ResultTable rows={(r as { rows: Record<string, unknown>[] }).rows} currency={currency} caption={r.q.title} />}
          {"truncated" in r && r.truncated ? <p className="help" style={{ padding: "6px 16px 10px" }}>Showing the first 20 rows.</p> : null}
        </Card>
      ))}
    </div>
  );
}
