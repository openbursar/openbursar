// Fresh-auth ceremony in the browser: a passkey assertion with user verification against /auth/reauth/*, which sets
// the 5-minute marker cookie. Used by postJson (src/islands/net.ts) when a route answers 403 "reauth_required".
import { startAuthentication } from "@simplewebauthn/browser";
import { explain } from "./passkey-client";

async function post(url: string, body: unknown = {}): Promise<any> {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), credentials: "same-origin" });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
  return j;
}

let inflight: Promise<void> | null = null;

/** Prompts for the passkey. Concurrent callers share one prompt. Throws an Error with a readable message on failure. */
export function reauth(): Promise<void> {
  return (inflight ??= (async () => {
    try {
      const optionsJSON = await post("/auth/reauth/options");
      let response;
      try { response = await startAuthentication({ optionsJSON }); } catch (e) { throw new Error(explain(e)); }
      await post("/auth/reauth/verify", { response });
    } finally {
      inflight = null;
    }
  })());
}
