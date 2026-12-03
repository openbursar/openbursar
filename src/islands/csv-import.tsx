// CSV import wizard: file -> columns -> account -> done. The browser only drives the UI; the server re-parses the
// uploaded file and re-validates the mapping on every request (see app/api/csv/*).
import { useCallback, useEffect, useMemo, useRef, useState } from "hono/jsx";
import { normalizeRows, type ColumnInfo, type DateFormat, type Mapping } from "@/lib/csv/map";
import { IconCheck } from "../ui/icons";
import { island } from "./island";
import { refresh } from "./net";

type Preview = {
  fileName: string; rowCount: number; delimiter: string; hasHeader: boolean; headers: string[]; rows: string[][];
  columns: ColumnInfo[]; mapping: Mapping; issues: string[];
};
type Summary = {
  total: number; imported: number; duplicates: number; skipped: number; skippedExamples: string[];
  firstDate: string | null; lastDate: string | null; balanceDays: number; account: string; connectionId?: string; dryRun: boolean;
};
export type ExistingCsvAccount = { id: string; name: string; kind: string; currency: string; lastImport: string | null };

const MAX_BYTES = 5 * 1024 * 1024;
const KINDS = [
  ["checking", "Checking"], ["savings", "Savings"], ["credit", "Credit card"], ["loan", "Loan"], ["investment", "Investment"], ["other", "Other"],
] as const;
const FMT_LABEL: Record<DateFormat, string> = { ymd: "YYYY-MM-DD", mdy: "MM/DD/YYYY", dmy: "DD/MM/YYYY", named: "Month names (Jan 5, 2024)" };
const STEPS = ["File", "Columns", "Account", "Done"];

/** Gzip big files in the browser so they stay under host request-body limits (Vercel: 4.5 MB). The server unpacks and re-checks the 5 MB limit. */
async function pack(file: File): Promise<Blob> {
  if (file.size < 512 * 1024 || typeof CompressionStream === "undefined") return file;
  try { return await new Response(file.stream().pipeThrough(new CompressionStream("gzip"))).blob(); } catch { return file; }
}

async function call<T>(url: string, body: FormData): Promise<T> {
  const r = await fetch(url, { method: "POST", body });
  const text = await r.text();
  let j: { error?: string } & Record<string, unknown> = {};
  try { j = JSON.parse(text); } catch { /* non-JSON body: a platform error page */ }
  if (!r.ok) throw new Error(j.error ?? (r.status === 413 ? "That file is too large for the server to accept. Split it into smaller files." : `Request failed (${r.status}).`));
  return j as T;
}

const pickFormat = (f: DateFormat[]): DateFormat | null => (f.includes("ymd") ? "ymd" : f.includes("named") ? "named" : f.length === 1 ? f[0] : null);

export const CsvImport = island("CsvImport", function CsvImport({ existing, baseCurrency }: { existing: ExistingCsvAccount[]; baseCurrency: string }) {
  const [step, setStep] = useState(0);
  const [file, setFile] = useState<File | null>(null);
  const [packed, setPacked] = useState<Blob | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [mapping, setMapping] = useState<Mapping | null>(null);
  const [chosenFmt, setChosenFmt] = useState<DateFormat | null>(null);
  const [kind, setKind] = useState<"new" | "existing">("new");
  const [acct, setAcct] = useState({ name: "", kind: "checking", currency: baseCurrency });
  const [pickedId, setExistingId] = useState("");
  // The list refreshes after an import; fall back to its first entry until the user picks one.
  const existingId = existing.some((a) => a.id === pickedId) ? pickedId : existing[0]?.id ?? "";
  const [dry, setDry] = useState<Summary | null>(null);
  const [result, setResult] = useState<Summary | null>(null);
  const [busy, setBusy] = useState<null | "preview" | "dry" | "import">(null);
  const [error, setError] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const upload = useCallback(async (f: File, hasHeader?: boolean) => {
    setError(null);
    if (f.size > MAX_BYTES) { setError(`That file is ${(f.size / 1048576).toFixed(1)} MB. The limit is 5 MB; split it by year and import the pieces.`); return; }
    setBusy("preview");
    try {
      const blob = await pack(f);
      const fd = new FormData();
      fd.set("file", blob, f.name);
      if (hasHeader !== undefined) fd.set("has_header", hasHeader ? "1" : "0");
      const p = await call<Preview>("/api/csv/preview", fd);
      setFile(f); setPacked(blob); setPreview(p); setMapping(p.mapping); setChosenFmt(null); setStep(1);
      setAcct((a) => ({ ...a, name: a.name || f.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim() }));
    } catch (e) { setError((e as Error).message); }
    setBusy(null);
  }, []);

  // ----- derived: date format -----
  const dateInfo = useMemo(() => {
    if (!preview || !mapping) return null;
    const col = preview.columns[mapping.date];
    const fmts = col?.dateFormats ?? [];
    const ambiguous = fmts.length > 1 && !fmts.includes("ymd") && !fmts.includes("named");
    const fmt = ambiguous ? (chosenFmt && fmts.includes(chosenFmt) ? chosenFmt : null) : pickFormat(fmts);
    return { fmts, ambiguous, fmt };
  }, [preview, mapping, chosenFmt]);

  const effective: Mapping | null = mapping && dateInfo?.fmt ? { ...mapping, dateFormat: dateInfo.fmt } : null;
  const split = !!mapping && mapping.amount == null;
  const problem = !preview || !mapping ? null
    : !dateInfo?.fmts.length ? "The selected date column doesn't contain dates this importer can read."
    : dateInfo.ambiguous && !dateInfo.fmt ? "Choose how the dates are written to continue."
    : mapping.date === mapping.description ? "Date and description need different columns."
    : split && (mapping.debit == null || mapping.credit == null) ? "Choose both the money-out and money-in columns."
    : !split && mapping.amount == null ? "Choose the amount column." : null;

  const kindIsLiability = (acct.kind === "credit" || acct.kind === "loan");
  const target = useMemo(() => kind === "existing"
    ? { kind: "existing" as const, connectionId: existingId }
    : { kind: "new" as const, account: { name: acct.name.trim() || "New account", kind: acct.kind, currency: acct.currency.trim().toUpperCase() } },
  [kind, existingId, acct]);

  const send = useCallback(async (dryRun: boolean) => {
    const fd = new FormData();
    fd.set("file", packed!, file!.name);
    fd.set("options", JSON.stringify({ mapping: effective, target, dryRun }));
    return call<{ summary: Summary }>("/api/csv/import", fd).then((r) => r.summary);
  }, [packed, file, effective, target]);

  // Dry run when entering the account step and when the target changes: shows new vs already-imported counts.
  useEffect(() => {
    if (step !== 2 || !effective || !packed) return;
    if (kind === "existing" && !existingId) return;
    let live = true;
    setBusy("dry"); setDry(null);
    const t = setTimeout(() => {
      send(true).then((s) => { if (live) { setDry(s); setError(null); } }).catch((e) => { if (live) setError((e as Error).message); }).finally(() => { if (live) setBusy(null); });
    }, 150);
    return () => { live = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, kind, existingId, mapping?.negateBalance, acct.kind]);

  const doImport = async () => {
    setBusy("import"); setError(null);
    try { setResult(await send(false)); setStep(3); /* the "existing account" list is refreshed from the server on the next visit */ } catch (e) { setError((e as Error).message); }
    setBusy(null);
  };
  const reset = () => { setStep(0); setFile(null); setPacked(null); setPreview(null); setMapping(null); setDry(null); setResult(null); setError(null); setChosenFmt(null); if (input.current) input.current.value = ""; };

  const set = (patch: Partial<Mapping>) => setMapping((m) => (m ? { ...m, ...patch } : m));
  const num = (v: string) => (v === "" ? null : Number(v));

  return (
    <div className="stack csv">
      <ol className="csv-steps" aria-label="Import progress">
        {STEPS.map((s, i) => (
          <li key={s} className={i === step ? "is-current" : i < step ? "is-done" : ""} aria-current={i === step ? "step" : undefined}>
            <span className="csv-step-n">{i < step ? <IconCheck size={12} /> : i + 1}</span>{s}{i < step ? <span className="sr-only"> (done)</span> : null}
          </li>
        ))}
      </ol>

      {error ? <div className="banner banner-error" role="alert"><div className="banner-body">{error}</div></div> : null}

      {step === 0 ? (
        <section className="card">
          <div className="card-head"><h2 className="card-title">Choose a file</h2></div>
          <label className={`csv-drop ${drag ? "is-drag" : ""}`} htmlFor="csv-file"
            onDragOver={(e: DragEvent) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
            onDrop={(e: DragEvent) => { e.preventDefault(); setDrag(false); const f = e.dataTransfer?.files?.[0]; if (f) void upload(f); }}>
            {busy === "preview" ? <span className="row"><span className="spinner" />Reading file…</span> : (
              <>
                <b>Drop a CSV here, or choose a file</b>
                <span className="help">Bank or card exports, or an old Mint, YNAB or Quicken export. Up to 5 MB and 50,000 rows.</span>
              </>
            )}
            <input ref={input} id="csv-file" name="file" type="file" accept=".csv,text/csv" className="sr-only" disabled={busy !== null}
              onChange={(e) => { const f = (e.target as HTMLInputElement).files?.[0]; if (f) void upload(f); }} />
          </label>
          <p className="help mt-3">The file is read by your own server and never sent anywhere else. Importing the same file twice is safe: transactions you already have are skipped. See the <a className="card-link" href="https://github.com/openbursar/openbursar/blob/main/docs/csv-import.md" target="_blank" rel="noreferrer">CSV import guide</a>.</p>
        </section>
      ) : null}

      {step === 1 && preview && mapping && dateInfo ? (
        <>
          <section className="card">
            <div className="card-head">
              <div>
                <h2 className="card-title">Match the columns</h2>
                <p className="help">{file?.name} · {preview.rowCount.toLocaleString("en-US")} rows · detected automatically, change anything that&rsquo;s wrong</p>
              </div>
              <label className="csv-check"><input type="checkbox" checked={mapping.hasHeader} disabled={busy !== null}
                onChange={(e) => file && void upload(file, (e.target as HTMLInputElement).checked)} />First row is a header</label>
            </div>
            {preview.issues.length ? <div className="banner banner-warn" role="status"><div className="banner-body">{preview.issues.join(" ")} Pick the columns below.</div></div> : null}

            <div className="csv-grid">
              <ColField id="m-date" label="Date" value={mapping.date} headers={preview.headers} onChange={(v) => { setChosenFmt(null); set({ date: v ?? 0 }); }} required />
              <ColField id="m-desc" label="Description" value={mapping.description} headers={preview.headers} onChange={(v) => set({ description: v ?? 0 })} required />
              <div className="field csv-span">
                <span className="label" id="amt-style">Amounts are in</span>
                <div className="segmented" role="group" aria-labelledby="amt-style">
                  <button type="button" aria-pressed={!split} onClick={() => {
                    const c = preview.columns.find((x) => x.numeric > 0.5 && x.dateLike < 0.5 && x.index !== mapping.balance);
                    set({ amount: mapping.amount ?? mapping.debit ?? c?.index ?? null, debit: null, credit: null });
                  }}>One column</button>
                  <button type="button" aria-pressed={split} onClick={() => {
                    const nums = preview.columns.filter((x) => x.numeric > 0.1 && x.dateLike < 0.5 && x.index !== mapping.balance);
                    set({ amount: null, debit: mapping.debit ?? nums[0]?.index ?? null, credit: mapping.credit ?? nums[1]?.index ?? null, typeColumn: null, positiveIsOut: false });
                  }}>Separate money out / in columns</button>
                </div>
              </div>
              {split ? (
                <>
                  <ColField id="m-debit" label="Money out (debit)" value={mapping.debit ?? null} headers={preview.headers} onChange={(v) => set({ debit: v })} required />
                  <ColField id="m-credit" label="Money in (credit)" value={mapping.credit ?? null} headers={preview.headers} onChange={(v) => set({ credit: v })} required />
                </>
              ) : (
                <ColField id="m-amount" label="Amount" value={mapping.amount ?? null} headers={preview.headers} onChange={(v) => set({ amount: v })} required />
              )}
              <ColField id="m-cat" label="Category" value={mapping.category ?? null} headers={preview.headers} onChange={(v) => set({ category: v })} optional hint="Mapped onto OpenBursar categories when it obviously matches" />
              <ColField id="m-bal" label="Balance" value={mapping.balance ?? null} headers={preview.headers} onChange={(v) => set({ balance: v })} optional hint="Backfills net-worth history" />
              {!split && preview.columns.some((c) => c.typeLike) ? (
                <ColField id="m-type" label="Debit / credit label" value={mapping.typeColumn ?? null} headers={preview.headers} onChange={(v) => set({ typeColumn: v })} optional hint="For exports where amounts are unsigned" />
              ) : null}
            </div>

            {!split ? (
              <label className="csv-check mt-3">
                <input type="checkbox" checked={mapping.positiveIsOut} disabled={mapping.typeColumn != null} onChange={(e) => set({ positiveIsOut: (e.target as HTMLInputElement).checked })} />
                <span>Positive numbers are money out <span className="muted">(typical for credit card exports)</span></span>
              </label>
            ) : null}

            {dateInfo.fmts.length > 0 && (dateInfo.ambiguous || dateInfo.fmts[0] !== "ymd") ? (
              <div className={`field mt-3 ${dateInfo.ambiguous ? "csv-attn" : ""}`}>
                <span className="label" id="date-fmt">Date format{dateInfo.ambiguous ? " (choose one)" : ""}</span>
                {dateInfo.ambiguous ? (
                  <>
                    <div className="segmented" role="group" aria-labelledby="date-fmt">
                      {dateInfo.fmts.map((f) => <button key={f} type="button" aria-pressed={dateInfo.fmt === f} onClick={() => setChosenFmt(f)}>{FMT_LABEL[f]}</button>)}
                    </div>
                    <span className="help">Every date in this column fits both formats, so it can&rsquo;t be told apart. Check the preview: it shows how each date will be read.</span>
                  </>
                ) : <span className="help">Detected: {FMT_LABEL[dateInfo.fmts[0]]}</span>}
              </div>
            ) : null}
          </section>

          <section className="card card-flush csv-pv">
            <div className="card-head card-head-row"><h2 className="card-title">Preview</h2><span className="muted">first {preview.rows.length} of {preview.rowCount.toLocaleString("en-US")} rows</span></div>
            <PreviewTable preview={preview} mapping={mapping} effective={effective} />
          </section>

          {problem ? <p className="err" role="alert">{problem}</p> : null}
          <div className="row-between">
            <button type="button" className="btn btn-secondary" onClick={reset}>Choose another file</button>
            <button type="button" className="btn btn-primary" disabled={!!problem} onClick={() => { setDry(null); setError(null); setStep(2); }}>Continue</button>
          </div>
        </>
      ) : null}

      {step === 2 && preview && mapping ? (
        <>
          <section className="card">
            <div className="card-head"><h2 className="card-title">Where should these go?</h2></div>
            <div className="radio-cards" role="radiogroup" aria-label="Target account">
              <label className={`csv-opt ${kind === "new" ? "is-on" : ""}`}><input type="radio" name="target" checked={kind === "new"} onChange={() => setKind("new")} /><span><b>New account</b><span className="help">A fresh account for this file.</span></span></label>
              <label className={`csv-opt ${kind === "existing" ? "is-on" : ""} ${existing.length ? "" : "is-off"}`}><input type="radio" name="target" disabled={!existing.length} checked={kind === "existing"} onChange={() => setKind("existing")} /><span><b>Existing CSV account</b><span className="help">{existing.length ? "Add to one you imported before." : "None yet."}</span></span></label>
            </div>

            {kind === "new" ? (
              <div className="csv-grid mt-4">
                <div className="field"><label htmlFor="a-name">Account name</label><input id="a-name" className="input" value={acct.name} maxLength={80} placeholder="e.g. Chase Checking 4821" onInput={(e) => setAcct({ ...acct, name: (e.target as HTMLInputElement).value })} /></div>
                <div className="field"><label htmlFor="a-kind">Type</label>
                  <select id="a-kind" className="input" onChange={(e) => { const k = (e.target as HTMLSelectElement).value; setAcct({ ...acct, kind: k }); const b = mapping.balance != null ? preview.columns[mapping.balance] : null; if (b) set({ negateBalance: (k === "credit" || k === "loan") && b.negative > 0.5 }); }}>
                    {KINDS.map(([v, l]) => <option key={v} value={v} selected={acct.kind === v}>{l}</option>)}
                  </select></div>
                <div className="field"><label htmlFor="a-cur">Currency</label><input id="a-cur" className="input" value={acct.currency} maxLength={3} style={{ textTransform: "uppercase", maxWidth: 96 }} onInput={(e) => setAcct({ ...acct, currency: (e.target as HTMLInputElement).value })} /></div>
              </div>
            ) : (
              <div className="field mt-4" style={{ maxWidth: 360 }}><label htmlFor="a-exist">Account</label>
                <select id="a-exist" className="input" onChange={(e) => setExistingId((e.target as HTMLSelectElement).value)}>
                  {existing.map((a) => <option key={a.id} value={a.id} selected={a.id === existingId}>{a.name} ({a.currency}){a.lastImport ? ` · last import ${a.lastImport}` : ""}</option>)}
                </select></div>
            )}

            {mapping.balance != null && (kind === "new" ? kindIsLiability : /credit|loan/i.test(existing.find((a) => a.id === existingId)?.kind ?? "")) ? (
              <label className="csv-check mt-2"><input type="checkbox" checked={mapping.negateBalance} onChange={(e) => set({ negateBalance: (e.target as HTMLInputElement).checked })} />
                <span>The balance column shows money owed as a negative number <span className="muted">(credit cards and loans)</span></span></label>
            ) : null}
          </section>

          <section className="card" aria-live="polite">
            <h2 className="card-title mb-2">Ready to import</h2>
            {busy === "dry" || !dry ? <span className="row muted">{busy === "dry" ? <><span className="spinner" />Checking against your existing transactions…</> : "—"}</span> : (
              <div className="csv-stats">
                <Stat n={dry.imported} label={dry.imported === 1 ? "new transaction" : "new transactions"} />
                <Stat n={dry.duplicates} label={dry.duplicates === 1 ? "duplicate skipped" : "duplicates skipped"} muted />
                {dry.skipped ? <Stat n={dry.skipped} label="unreadable rows" warn /> : null}
              </div>
            )}
            {dry ? <p className="help mt-2">
              {dry.firstDate && dry.lastDate ? `${dry.firstDate} to ${dry.lastDate}` : ""}
              {dry.balanceDays ? ` · balance history for ${dry.balanceDays} ${dry.balanceDays === 1 ? "day" : "days"}` : mapping.balance == null ? " · no balance column, so net-worth history won't be backfilled" : ""}
              {dry.skippedExamples.length ? ` · skipped ${dry.skippedExamples.join("; ")}` : ""}
            </p> : null}
          </section>

          <div className="row-between">
            <button type="button" className="btn btn-secondary" onClick={() => { setError(null); setStep(1); }} disabled={busy === "import"}>Back</button>
            <button type="button" className="btn btn-primary" onClick={doImport}
              disabled={busy !== null || !dry || (kind === "new" && (!acct.name.trim() || !/^[A-Za-z]{3}$/.test(acct.currency.trim()))) || (kind === "existing" && !existingId)}>
              {busy === "import" ? <span className="spinner" /> : null}{dry ? `Import ${dry.imported.toLocaleString("en-US")} ${dry.imported === 1 ? "transaction" : "transactions"}` : "Import"}
            </button>
          </div>
        </>
      ) : null}

      {step === 3 && result ? (
        <section className="card" aria-live="polite">
          <div className="card-head"><h2 className="card-title">Import complete</h2></div>
          <div className="csv-stats">
            <Stat n={result.imported} label={result.imported === 1 ? "new transaction" : "new transactions"} good />
            <Stat n={result.duplicates} label={result.duplicates === 1 ? "duplicate skipped" : "duplicates skipped"} muted />
            {result.skipped ? <Stat n={result.skipped} label="unreadable rows skipped" warn /> : null}
          </div>
          <p className="help mt-3">
            Added to <b>{result.account}</b>
            {result.firstDate && result.lastDate ? ` · ${result.firstDate} to ${result.lastDate}` : ""}
            {result.balanceDays ? ` · ${result.balanceDays} days of balance history backfilled` : ""}.
            {result.skippedExamples.length ? ` Skipped ${result.skippedExamples.join("; ")}.` : ""}
          </p>
          <div className="row mt-4">
            <a className="btn btn-primary" href="/transactions">View transactions</a>
            <button type="button" className="btn btn-secondary" onClick={reset}>Import another file</button>
            <a className="btn btn-ghost" href="/settings#accounts">Back to settings</a>
          </div>
        </section>
      ) : null}
    </div>
  );
});

function Stat({ n, label, muted, warn, good }: { n: number; label: string; muted?: boolean; warn?: boolean; good?: boolean }) {
  return (
    <div className="csv-stat">
      <span className={`csv-stat-n num ${muted ? "muted" : ""} ${warn ? "csv-warn" : ""} ${good ? "pos" : ""}`}>{n.toLocaleString("en-US")}</span>
      <span className="csv-stat-l">{label}</span>
    </div>
  );
}

function ColField({ id, label, value, headers, onChange, optional, required, hint }: {
  id: string; label: string; value: number | null; headers: string[]; onChange: (v: number | null) => void; optional?: boolean; required?: boolean; hint?: string;
}) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}{optional ? <span className="muted"> (optional)</span> : null}</label>
      <select id={id} className="input" required={required} aria-invalid={required && value == null ? true : undefined}
        onChange={(e) => { const v = (e.target as HTMLSelectElement).value; onChange(v === "" ? null : Number(v)); }}>
        {optional ? <option value="" selected={value == null}>None</option> : value == null ? <option value="" selected>Choose…</option> : null}
        {headers.map((h, i) => <option key={i} value={i} selected={value === i}>{h}</option>)}
      </select>
      {hint ? <span className="help">{hint}</span> : null}
    </div>
  );
}

function PreviewTable({ preview, mapping, effective }: { preview: Preview; mapping: Mapping; effective: Mapping | null }) {
  const roles = new Map<number, string>();
  const add = (i: number | null | undefined, r: string) => { if (i != null) roles.set(i, (roles.get(i) ? roles.get(i) + " + " : "") + r); };
  add(mapping.date, "Date"); add(mapping.description, "Description"); add(mapping.amount, "Amount"); add(mapping.debit, "Out"); add(mapping.credit, "In");
  add(mapping.category, "Category"); add(mapping.balance, "Balance"); add(mapping.typeColumn, "Type");
  const interpreted = preview.rows.map((r) => (effective ? normalizeRows([r], effective).rows[0] ?? null : null));
  return (
    <div className="table-wrap">
      <table className="tbl csv-tbl">
        <thead>
          <tr>
            {preview.headers.map((h, i) => (
              <th key={i} scope="col">{h}{roles.has(i) ? <span className="badge badge-outline csv-role">{roles.get(i)}</span> : null}</th>
            ))}
            <th scope="col" className="csv-out">Will import as</th>
          </tr>
        </thead>
        <tbody>
          {preview.rows.map((r, k) => {
            const it = interpreted[k];
            return (
              <tr key={k}>
                {preview.headers.map((_, i) => <td key={i} className={`${roles.has(i) ? "csv-mapped" : "csv-unmapped"} ${i === mapping.description ? "desc" : ""}`} title={r[i]}>{r[i]}</td>)}
                <td className="csv-out">
                  {it ? (
                    <span className="row" style={{ gap: 8, flexWrap: "nowrap" }}>
                      <span className="num">{it.date}</span>
                      <span className={`num tx-amt ${it.amount > 0 ? "in" : ""}`}>{it.amount < 0 ? "−" : "+"}{Math.abs(it.amount).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                      {it.category ? <span className="badge badge-neutral">{it.category.toLowerCase().replace(/_/g, " ")}</span> : null}
                    </span>
                  ) : <span className="muted">{effective ? "can't read this row" : "choose a date format"}</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
