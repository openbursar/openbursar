import { useState } from "hono/jsx";
import { island } from "./island";
import { refresh } from "./net";

export type ConnectFormField = { key: string; label: string; secret?: boolean; required?: boolean; help?: string; multiline?: boolean; type?: "text" | "boolean" };
/**
 * kind "config" is the plugin settings form: POST the values to `endpoint`; `saved` lists secret keys that already have a
 * value (shown as "saved", never echoed; left blank = unchanged), `initial` the current non-secret values, `locked`
 * the keys an environment variable overrides.
 */
export type ConnectFormProps = { provider: string; name: string; kind: "token" | "redirect" | "config"; fields: ConnectFormField[]; endpoint?: string; saved?: string[]; initial?: Record<string, string>; locked?: string[] };

/** Only http(s) targets: the redirect URL comes from a provider (possibly a plugin). */
export const safeRedirect = (u: unknown): string | null => {
  if (typeof u !== "string") return null;
  try { return /^https?:$/.test(new URL(u).protocol) ? u : null; } catch { return null; }
};

/**
 * The connect form for any provider that declares `fields` (src/ui/provider-forms.tsx builds the props from data).
 * token: POST the values to /api/connect/:id/complete. redirect: POST them as options to /begin, then go to redirectUri.
 */
export const ConnectForm = island("ConnectForm", function ConnectForm({ provider, name, kind, fields, endpoint, saved = [], initial = {}, locked = [] }: ConnectFormProps) {
  const [values, setValues] = useState<Record<string, string>>(initial);
  const [done, setDone] = useState(false);
  const isConfig = kind === "config";
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const clean = (f: ConnectFormField) => (f.multiline ? (values[f.key] ?? "").split("\n").map((l) => l.trim()).filter(Boolean).join("\n") : (values[f.key] ?? "").trim());
  const missing = !isConfig && fields.some((f) => f.required && !clean(f));
  const post = (action: string, payload: unknown) => fetch(`/api/connect/${encodeURIComponent(provider)}/${action}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
  });

  async function submit(e: Event) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setDone(false);
    const data = Object.fromEntries(fields.filter((f) => !isConfig || (!locked.includes(f.key) && !(f.secret && !clean(f)))).map((f) => [f.key, clean(f)]));
    try {
      if (isConfig) {
        const r = await fetch(endpoint ?? "", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
        const b = (await r.json().catch(() => ({}))) as { error?: string };
        if (!r.ok) { setError(b.error ?? "Couldn't save. Try again."); return; }
        setValues((v) => Object.fromEntries(Object.entries(v).filter(([k]) => !fields.find((f) => f.key === k)?.secret)));
        setDone(true);
        return;
      }
      const res = await post(kind === "redirect" ? "begin" : "complete", kind === "redirect" ? { options: data } : data);
      const body = (await res.json().catch(() => ({}))) as { error?: string; redirectUri?: string };
      if (!res.ok) { setError(body.error ?? `Couldn't connect to ${name}. Try again.`); return; }
      if (kind === "redirect") {
        const to = safeRedirect(body.redirectUri);
        if (!to) { setError(`${name} didn't say where to continue. Try again.`); return; }
        window.location.assign(to);
        return;
      }
      setValues({});
      refresh();
    } catch {
      setError("Couldn't reach OpenBursar. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} style={{ maxWidth: 420 }} data-connect-form={provider}>
      {fields.map((f) => {
        const id = `connect-${provider}-${f.key}`;
        const set = (v: string) => setValues({ ...values, [f.key]: v });
        return (
          <div className="field" key={f.key}>
            {f.type === "boolean"
              ? <label htmlFor={id}><input id={id} name={f.key} type="checkbox" checked={values[f.key] === "true"} disabled={locked.includes(f.key)} onChange={(e) => set((e.target as HTMLInputElement).checked ? "true" : "false")} /> {f.label}</label>
              : <label htmlFor={id}>{f.label}</label>}
            {f.type === "boolean" ? null : f.multiline
              ? <textarea id={id} name={f.key} className="input mono" rows={3} value={values[f.key] ?? ""} onInput={(e) => set((e.target as HTMLTextAreaElement).value)}
                  autoComplete="off" spellCheck={false} required={f.required} aria-invalid={error ? true : undefined}
                  style={{ height: "auto", padding: "6px 10px", resize: "vertical" }} />
              : <input id={id} name={f.key} className="input mono" type={f.secret ? "password" : "text"} placeholder={f.secret && saved.includes(f.key) ? "saved" : undefined} disabled={locked.includes(f.key)} value={values[f.key] ?? ""} onInput={(e) => set((e.target as HTMLInputElement).value)}
                  autoComplete="off" spellCheck={false} required={f.required} aria-invalid={error ? true : undefined} />}
            {f.help || f.secret ? <span className="help">{f.help}{f.help && f.secret ? " " : ""}{f.secret ? "Stored encrypted." : ""}</span> : null}
            {locked.includes(f.key) ? <span className="help">Set by an environment variable.</span> : null}
            {f.secret && saved.includes(f.key) ? <span className="help">Saved. Leave blank to keep it.</span> : null}
          </div>
        );
      })}
      {error ? <p className="err mb-2" role="alert">{error}</p> : null}
      {done ? <p className="help mb-2" role="status">Saved.</p> : null}
      <button className="btn btn-primary" disabled={busy || missing}>{busy ? <span className="spinner" /> : null}{isConfig ? "Save settings" : `Connect ${name}`}</button>
    </form>
  );
});
