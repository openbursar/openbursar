import { useState } from "hono/jsx";
import { island } from "./island";
import { refresh } from "./net";

export type ConnectFormField = { key: string; label: string; secret?: boolean; required?: boolean; help?: string; multiline?: boolean };
export type ConnectFormProps = { provider: string; name: string; kind: "token" | "redirect"; fields: ConnectFormField[] };

/** Only http(s) targets: the redirect URL comes from a provider (possibly a plugin). */
export const safeRedirect = (u: unknown): string | null => {
  if (typeof u !== "string") return null;
  try { return /^https?:$/.test(new URL(u).protocol) ? u : null; } catch { return null; }
};

/**
 * The connect form for any provider that declares `fields` (src/ui/provider-forms.tsx builds the props from data).
 * token: POST the values to /api/connect/:id/complete. redirect: POST them as options to /begin, then go to redirectUri.
 */
export const ConnectForm = island("ConnectForm", function ConnectForm({ provider, name, kind, fields }: ConnectFormProps) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const clean = (f: ConnectFormField) => (f.multiline ? (values[f.key] ?? "").split("\n").map((l) => l.trim()).filter(Boolean).join("\n") : (values[f.key] ?? "").trim());
  const missing = fields.some((f) => f.required && !clean(f));
  const post = (action: string, payload: unknown) => fetch(`/api/connect/${encodeURIComponent(provider)}/${action}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
  });

  async function submit(e: Event) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const data = Object.fromEntries(fields.map((f) => [f.key, clean(f)]));
    try {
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
            <label htmlFor={id}>{f.label}</label>
            {f.multiline
              ? <textarea id={id} name={f.key} className="input mono" rows={3} value={values[f.key] ?? ""} onInput={(e) => set((e.target as HTMLTextAreaElement).value)}
                  autoComplete="off" spellCheck={false} required={f.required} aria-invalid={error ? true : undefined}
                  style={{ height: "auto", padding: "6px 10px", resize: "vertical" }} />
              : <input id={id} name={f.key} className="input mono" type={f.secret ? "password" : "text"} value={values[f.key] ?? ""} onInput={(e) => set((e.target as HTMLInputElement).value)}
                  autoComplete="off" spellCheck={false} required={f.required} aria-invalid={error ? true : undefined} />}
            {f.help || f.secret ? <span className="help">{f.help}{f.help && f.secret ? " " : ""}{f.secret ? "Stored encrypted." : ""}</span> : null}
          </div>
        );
      })}
      {error ? <p className="err mb-2" role="alert">{error}</p> : null}
      <button className="btn btn-primary" disabled={busy || missing}>{busy ? <span className="spinner" /> : null}Connect {name}</button>
    </form>
  );
});
