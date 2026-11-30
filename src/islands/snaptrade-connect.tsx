import { useState } from "hono/jsx";
import { island } from "./island";
import { refresh } from "./net";

/** Paste a SnapTrade Personal API key (Client ID + Consumer Key). The server checks it with a real call and stores it encrypted. */
export const SnaptradeConnect = island("SnaptradeConnect", function SnaptradeConnect() {
  const [clientId, setClientId] = useState("");
  const [consumerKey, setConsumerKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: Event) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/connect/snaptrade/complete", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ client_id: clientId.trim(), consumer_key: consumerKey.trim() }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) { setError(body.error ?? "Couldn't connect to SnapTrade. Try again."); return; }
      setClientId("");
      setConsumerKey("");
      refresh();
    } catch {
      setError("Couldn't reach OpenBursar. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} style={{ maxWidth: 420 }}>
      <div className="field">
        <label htmlFor="snaptrade-client-id">Client ID</label>
        <input id="snaptrade-client-id" className="input mono" value={clientId} onInput={(e) => setClientId((e.target as HTMLInputElement).value)}
          autoComplete="off" spellCheck={false} required aria-invalid={error ? true : undefined} />
      </div>
      <div className="field">
        <label htmlFor="snaptrade-consumer-key">Consumer key</label>
        <input id="snaptrade-consumer-key" className="input mono" type="password" value={consumerKey} onInput={(e) => setConsumerKey((e.target as HTMLInputElement).value)}
          autoComplete="off" spellCheck={false} required aria-invalid={error ? true : undefined} />
        <span className="help">From the API Key page of your SnapTrade dashboard. Link your brokerages in the dashboard first. Stored encrypted.</span>
      </div>
      {error ? <p className="err mb-2" role="alert">{error}</p> : null}
      <button className="btn btn-primary" disabled={busy || !clientId.trim() || !consumerKey.trim()}>{busy ? <span className="spinner" /> : null}Connect SnapTrade</button>
    </form>
  );
});
