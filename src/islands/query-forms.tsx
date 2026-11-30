import { useState } from "hono/jsx";
import { ResultTable } from "../ui/result-table";
import { island } from "./island";
import { postJson, refresh } from "./net";

type P = { name: string; type: string; default: string | number | null; required: boolean; description?: string };
export type QueryFormValue = { id?: string; slug: string; title: string; description: string; sql: string; params: P[]; expose_as_tool: boolean; show_on_dashboard: boolean };

const EMPTY: QueryFormValue = { slug: "", title: "", description: "", sql: "", params: [], expose_as_tool: true, show_on_dashboard: false };

export const QueryForm = island("QueryForm", function QueryForm({ value = EMPTY }: { value?: QueryFormValue }) {
  const [params, setParams] = useState<P[]>(value.params);
  // Submitted by hand (not via the form `action` prop) because React resets the form after an action,
  // which would wipe the user's SQL when validation fails.
  const [pending, setPending] = useState(false);
  const [state, setState] = useState<{ error?: string; ok?: boolean }>({});
  const id = value.id ?? "new";
  const set = (i: number, patch: Partial<P>) => setParams((ps) => ps.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  return (
    <form className="query-form" onSubmit={async (e) => {
      e.preventDefault();
      const fd = Object.fromEntries(new FormData(e.currentTarget as HTMLFormElement));
      setPending(true);
      try { await postJson("/actions/queries", fd); setState({ ok: true }); refresh(); }
      catch (err) { setState({ error: (err as Error).message }); setPending(false); }
    }}>
      {value.id ? <input type="hidden" name="id" value={value.id} /> : null}
      <input type="hidden" name="pcount" value={params.length} />
      <div className="field"><label htmlFor={`q-title-${id}`}>Title</label>
        <input id={`q-title-${id}`} name="title" className="input" value={value.title} required /></div>
      <div className="field"><label htmlFor={`q-slug-${id}`}>Slug <span className="muted">(tool name is q_slug)</span></label>
        <input id={`q-slug-${id}`} name="slug" className="input mono" value={value.slug} pattern="[a-z0-9_]+" maxLength={48} required placeholder="dining_by_weekday" /></div>
      <div className="field qf-wide"><label htmlFor={`q-desc-${id}`}>Description <span className="muted">(shown to AI as the tool description)</span></label>
        <input id={`q-desc-${id}`} name="description" className="input" value={value.description} /></div>
      <div className="field qf-wide"><label htmlFor={`q-sql-${id}`}>SQL <span className="muted">(one SELECT over the agent views; use $1, $2… for parameters in the order below)</span></label>
        <textarea id={`q-sql-${id}`} name="sql" className="input mono sql-input" rows={7} spellCheck={false} required>{value.sql}</textarea></div>

      <div className="qf-wide">
        <div className="row-between"><span className="label">Parameters</span>
          {params.length < 8 ? <button type="button" className="btn btn-ghost btn-sm" onClick={() => setParams([...params, { name: "", type: "text", default: "", required: false }])}>Add parameter</button> : null}</div>
        {params.length === 0 ? <p className="help">None. Add one to let the query take input ($1, $2…).</p> : null}
        {params.map((p, i) => (
          <div key={i} className="param-row">
            <span className="mono param-ix">${i + 1}</span>
            <input name={`p${i}_name`} className="input mono" value={p.name} onInput={(e) => set(i, { name: (e.target as HTMLInputElement).value })} placeholder="name" aria-label={`Parameter ${i + 1} name`} />
            <select name={`p${i}_type`} className="input" onChange={(e) => set(i, { type: (e.target as HTMLSelectElement).value })} aria-label={`Parameter ${i + 1} type`}>
              <option value="text" selected={p.type === "text"}>text</option><option value="number" selected={p.type === "number"}>number</option><option value="date" selected={p.type === "date"}>date</option>
            </select>
            <input name={`p${i}_default`} className="input" value={p.default ?? ""} onInput={(e) => set(i, { default: (e.target as HTMLInputElement).value })}
              placeholder={p.type === "date" ? "default: today-90d" : "default"} aria-label={`Parameter ${i + 1} default`} />
            <label className="check"><input type="checkbox" name={`p${i}_required`} checked={p.required} onChange={(e) => set(i, { required: (e.target as HTMLInputElement).checked })} />required</label>
            <input type="hidden" name={`p${i}_description`} value={p.description ?? ""} />
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setParams(params.filter((_, j) => j !== i))} aria-label={`Remove parameter ${i + 1}`}>Remove</button>
          </div>
        ))}
        {params.some((p) => p.type === "date") ? <p className="help">Date defaults: YYYY-MM-DD, today, today-30d, month_start, year_start.</p> : null}
      </div>

      <div className="qf-wide row">
        <label className="check"><input type="checkbox" name="expose_as_tool" checked={value.expose_as_tool} />Expose to AI as a tool</label>
        <label className="check"><input type="checkbox" name="show_on_dashboard" checked={value.show_on_dashboard} />Show on Overview</label>
      </div>
      <div className="qf-wide row">
        <button className="btn btn-primary btn-sm" disabled={pending}>{pending ? <span className="spinner" /> : null}{value.id ? "Save changes" : "Test and save"}</button>
        <span className="help">Saving runs the query once (with its defaults) in the read-only sandbox.</span>
      </div>
      {state.error ? <p className="errbox qf-wide" role="alert">{state.error}</p> : null}
      {state.ok && !value.id ? <p className="pos qf-wide" role="status">Saved.</p> : null}
    </form>
  );
});

type TestResult = { error?: string; rows?: Record<string, unknown>[]; truncated?: boolean };

export const QueryTest = island("QueryTest", function QueryTest({ id, currency }: { id: string; currency: string }) {
  const [pending, setPending] = useState(false);
  const [res, setRes] = useState<TestResult | null>(null);
  return (
    <>
      <button type="button" className="btn btn-secondary btn-sm" disabled={pending} aria-busy={pending}
        onClick={async () => {
          setPending(true);
          try { setRes(await postJson<TestResult>(`/actions/queries/${id}/test`)); } catch (e) { setRes({ error: (e as Error).message }); }
          setPending(false);
        }}>{pending ? <span className="spinner" /> : null}Test</button>
      {res ? (
        <div className="query-result">
          {res.error ? <p className="errbox" role="alert">{res.error}</p> : (
            <>
              <ResultTable rows={res.rows ?? []} currency={currency} />
              <p className="help" style={{ padding: "6px 16px" }}>{res.truncated ? "First 20 rows." : `${res.rows?.length ?? 0} row${res.rows?.length === 1 ? "" : "s"}.`} <button type="button" className="btn-link" onClick={() => setRes(null)}>Hide</button></p>
            </>
          )}
        </div>
      ) : null}
    </>
  );
});
