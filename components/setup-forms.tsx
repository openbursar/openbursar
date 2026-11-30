"use client";
import { useActionState } from "react";
import { savePlaidKeys } from "@/app/actions";

export function PlaidKeysForm({ envLocked, current }: { envLocked: boolean; current?: "sandbox" | "production" }) {
  const [state, action, pending] = useActionState(savePlaidKeys, {});
  if (envLocked) return <p className="help">Plaid keys are set with environment variables (PLAID_CLIENT_ID / PLAID_SECRET). Remove those to manage keys here.</p>;
  return (
    <form action={action} style={{ maxWidth: 420 }}>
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
        <select id="env" name="env" className="input" defaultValue={current ?? "sandbox"}>
          <option value="sandbox">Sandbox (test banks, free)</option>
          <option value="production">Production (real accounts)</option>
        </select>
      </div>
      {state.error ? <p className="err mb-2" role="alert">{state.error}</p> : null}
      {state.ok ? <p className="pos" role="status">Keys work and are saved (encrypted).</p> : null}
      <button className="btn btn-primary" disabled={pending}>{pending ? <span className="spinner" /> : null}Test and save keys</button>
    </form>
  );
}
