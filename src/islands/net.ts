// Browser-side helpers for talking to the web layer's JSON routes (src/web/actions.ts, src/web/api.ts).
import { reauth } from "./reauth";

/**
 * POST JSON, return the parsed JSON body. Throws Error(message) on a non-2xx answer (`{ error }` is the message).
 * On 403 `{ error: "reauth_required" }` it runs the passkey ceremony (src/islands/reauth.tsx) and retries once.
 */
export async function postJson<T = any>(url: string, body: unknown = {}): Promise<T> {
  const send = () => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), credentials: "same-origin" });
  let r = await send();
  let j = await r.json().catch(() => ({}));
  if (r.status === 403 && j.error === "reauth_required") {
    await reauth();
    r = await send();
    j = await r.json().catch(() => ({}));
  }
  if (!r.ok) throw new Error(j.error ?? `Request failed (${r.status})`);
  return j as T;
}

/** The old `router.refresh()`: the server re-renders the page. */
export const refresh = () => location.reload();
