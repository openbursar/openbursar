// First-run checks, computed on the server on every render (ui-design §5.8). No "mark as done" buttons.
import { db } from "./db";
import { env, missingEnv } from "./env";
import { decrypt, encrypt, masterSecret } from "./crypto";
import { getSetting } from "./settings";
import { plaidProvider } from "./providers/plaid";
import { PROVIDERS, providerConfig } from "./providers";

export type Check = { ok: boolean; detail?: string };

async function fetchJson(url: string): Promise<unknown | null> {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(4000), cache: "no-store" });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

export const supabaseRef = () => {
  try { return new URL(env.supabaseUrl).hostname.split(".")[0]; } catch { return ""; }
};
export const supabaseDash = (path = "") => `https://supabase.com/dashboard/project/${supabaseRef()}${path}`;

/** Infrastructure checks that can run before anyone signs in. */
export async function infraChecks() {
  const missing = missingEnv();
  const out: Record<string, Check> = {};
  out.env = missing.length ? { ok: false, detail: `Missing environment variables: ${missing.join(", ")}` } : { ok: true };

  try {
    const [m] = await db()`select count(*)::int as n from fin.schema_migrations`;
    out.db = m.n >= 3 ? { ok: true } : { ok: false, detail: "Database migrations haven't run. Redeploy so the build can apply them." };
  } catch (e) {
    out.db = { ok: false, detail: `Can't reach the database: ${(e as Error).message}` };
  }

  // Encryption: store a canary; if it no longer decrypts, the master secret changed.
  try {
    masterSecret();
    if (out.db.ok) {
      const [row] = await db()`select secret_enc from fin.settings where key = 'canary'`;
      if (!row) await db()`insert into fin.settings (key, secret_enc) values ('canary', ${encrypt("ok")}) on conflict do nothing`;
      else decrypt(String(row.secret_enc));
    }
    out.encryption = { ok: true, detail: masterSecret().source };
  } catch (e) {
    const msg = (e as Error).message;
    out.encryption = { ok: false, detail: msg.includes("master secret") ? msg :
      "Encrypted data can't be read: the master secret (SUPABASE_SECRET_KEY or TOKEN_ENC_KEY) changed. Restore it, or re-enter provider keys and reconnect accounts." };
  }

  if (!missing.includes("NEXT_PUBLIC_SUPABASE_URL")) {
    const meta = (await fetchJson(`${env.supabaseUrl}/.well-known/oauth-authorization-server/auth/v1`)) as { registration_endpoint?: string } | null;
    out.oauthServer = !meta ? { ok: false, detail: "Supabase's OAuth 2.1 server is off." }
      : !meta.registration_endpoint ? { ok: false, detail: "Dynamic client registration is off (claude.ai needs it)." } : { ok: true };
    const jwks = (await fetchJson(`${env.supabaseUrl}/auth/v1/.well-known/jwks.json`)) as { keys?: { kty?: string }[] } | null;
    out.jwks = jwks?.keys?.some((k) => k.kty && k.kty !== "oct") ? { ok: true }
      : { ok: false, detail: "This project signs tokens with a shared secret. Switch to asymmetric JWT signing keys (Settings → JWT Keys)." };
  }
  return out;
}

export async function ownerCount(): Promise<number> {
  try {
    const [r] = await db()`select count(*)::int as n from fin.members`;
    return r.n;
  } catch {
    return 0;
  }
}

/** Checks that need data (run for signed-in owners). */
export async function dataChecks() {
  const plaid = await providerConfig(plaidProvider);
  const conns = await db()`
    select id, provider, institution_name, status, error, last_synced_at, sync_lease_until > now() as syncing
    from fin.connections where status <> 'disconnected' order by created_at`;
  const mcp = await getSetting<{ at: string; client?: string }>("mcp_last_used");
  // Providers that need keys (Plaid, SnapTrade, ...) and have them. Providers without a configSchema (SimpleFIN, CSV, Demo) need none.
  const configured: { id: string; name: string }[] = [];
  for (const p of PROVIDERS) {
    if (p.configSchema && (await providerConfig(p)).config) configured.push({ id: p.id, name: p.name });
  }
  return { plaid: { configured: !!plaid.config, source: plaid.source, env: plaid.config?.env }, configured, conns, mcp };
}
