import { useState } from "hono/jsx";
import { island } from "./island";
import { postJson, refresh } from "./net";

export const PlaidKeysForm = island("PlaidKeysForm", function PlaidKeysForm({ envLocked, current }: { envLocked: boolean; current?: "sandbox" | "production" }) {
  const [pending, setPending] = useState(false);
  const [state, setState] = useState<{ error?: string; ok?: boolean }>({});
  if (envLocked) return <p className="help">Plaid keys are set with environment variables (PLAID_CLIENT_ID / PLAID_SECRET). Remove those to manage keys here.</p>;
  return (
    <form style={{ maxWidth: 420 }} onSubmit={async (e) => {
      e.preventDefault();
      const fd = new FormData(e.currentTarget as HTMLFormElement);
      setPending(true); setState({});
      try {
        await postJson("/actions/plaid-keys", { clientId: fd.get("clientId"), secret: fd.get("secret"), env: fd.get("env") });
        setState({ ok: true });
        setTimeout(refresh, 900);
      } catch (err) { setState({ error: (err as Error).message }); setPending(false); }
    }}>
      <div className="field">
        <label htmlFor="clientId">client_id</label>
        <input id="clientId" name="clientId" className="input mono" autoComplete="off" required />
      </div>
      <div className="field">
        <label htmlFor="secret">Secret</label>
        <input id="secret" name="secret" type="password" className="input mono" autoComplete="off" required />
        <span className="help">Plaid has a different secret for Sandbox and Production. Use the one matching the environment below.</span>
      </div>
      <div className="field">
        <label htmlFor="env">Environment</label>
        <select id="env" name="env" className="input">
          <option value="sandbox" selected={current !== "production"}>Sandbox (test banks, free)</option>
          <option value="production" selected={current === "production"}>Production (real accounts)</option>
        </select>
      </div>
      {state.error ? <p className="err mb-2" role="alert">{state.error}</p> : null}
      {state.ok ? <p className="pos" role="status">Keys work and are saved (encrypted).</p> : null}
      <button className="btn btn-primary" disabled={pending}>{pending ? <span className="spinner" /> : null}Test and save keys</button>
    </form>
  );
});
