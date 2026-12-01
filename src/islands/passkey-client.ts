// Browser side of the passkey ceremonies (the server half is lib/auth/passkeys.ts, routes /auth/*).
import { browserSupportsWebAuthn, startAuthentication, startRegistration } from "@simplewebauthn/browser";

export const passkeysSupported = () => browserSupportsWebAuthn();

async function post(url: string, body: unknown = {}): Promise<any> {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), credentials: "same-origin" });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
  return j;
}

/** Turns a WebAuthn failure into a sentence a person can act on. */
export function explain(e: unknown): string {
  const err = e as { name?: string; message?: string };
  if (err?.name === "NotAllowedError" || err?.name === "AbortError") return "The passkey prompt was cancelled or timed out. Try again.";
  if (err?.name === "InvalidStateError") return "This device already has a passkey for OpenBursar. Use it to sign in.";
  if (err?.name === "SecurityError") return "Passkeys need a secure (https) address. Open the site by its normal address and try again.";
  return err?.message || "Something went wrong. Try again.";
}

function browserTimezone(): string | undefined {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined; } catch { return undefined; }
}

/** First run: prove the setup code, create the first passkey. Resolves when the owner session cookie is set. */
export async function claimOwner(setupCode: string, label?: string): Promise<void> {
  const optionsJSON = await post("/auth/register/options", { setupCode });
  const response = await startRegistration({ optionsJSON });
  await post("/auth/register/verify", { response, label, timezone: browserTimezone() });
}

/** Add another passkey to a signed-in owner. */
export async function addPasskey(label?: string): Promise<void> {
  const optionsJSON = await post("/auth/register/options", {});
  const response = await startRegistration({ optionsJSON });
  await post("/auth/register/verify", { response, label, timezone: browserTimezone() });
}

export async function signInWithPasskey(): Promise<void> {
  const optionsJSON = await post("/auth/login/options", {});
  const response = await startAuthentication({ optionsJSON });
  await post("/auth/login/verify", { response, timezone: browserTimezone() });
}
