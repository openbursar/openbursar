"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";

/** Paste a SimpleFIN setup token. The server claims it and stores the resulting access URL encrypted. */
export function SimplefinConnect() {
  const router = useRouter();
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/connect/simplefin/complete", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ setup_token: token.trim() }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) { setError(body.error ?? "Couldn't connect to SimpleFIN. Try again."); return; }
      setToken("");
      router.refresh();
    } catch {
      setError("Couldn't reach OpenBursar. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} style={{ maxWidth: 420 }}>
      <div className="field">
        <label htmlFor="simplefin-token">Setup token</label>
        <textarea id="simplefin-token" className="input mono" rows={3} value={token} onChange={(e) => setToken(e.target.value)}
          autoComplete="off" spellCheck={false} required aria-invalid={error ? true : undefined}
          style={{ height: "auto", padding: "6px 10px", resize: "vertical" }} />
        <span className="help">Paste the whole token. It&rsquo;s used once to get access, then stored encrypted.</span>
      </div>
      {error ? <p className="err mb-2" role="alert">{error}</p> : null}
      <button className="btn btn-primary" disabled={busy || !token.trim()}>{busy ? <span className="spinner" /> : null}Connect SimpleFIN</button>
    </form>
  );
}
