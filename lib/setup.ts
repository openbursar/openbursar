// First-run checks, computed on the server on every render (ui-design §5.8). No "mark as done" buttons.
import { all, exec, first, sql } from "./db";
import { missingEnv } from "./env";
import { decrypt, encrypt, masterSecret } from "./crypto";
import { getMcpUse } from "./auth/store";
import { authEnv } from "./owner";
import { plaidProvider } from "./providers/plaid";
import { PROVIDERS, providerConfig } from "./providers";
import { ownerExists } from "./owner";

export type Check = { ok: boolean; detail?: string };

/** Objects the app needs; if all exist the migrations ran. */
const REQUIRED = ["fin_settings", "fin_connections", "fin_transactions", "fin_rules", "fin_saved_queries", "fin_owner", "fin_passkeys", "agent_transactions", "agent_accounts"];

/** Infrastructure checks that can run before anyone signs in: secret present, D1 reachable, migrations applied, encryption usable. */
export async function infraChecks() {
  const missing = missingEnv();
  const out: Record<string, Check> = {};
  out.env = missing.length
    ? { ok: false, detail: `Missing secret: ${missing.join(", ")}. Set it in Cloudflare (Worker > Settings > Variables and Secrets) and redeploy.` }
    : { ok: true };

  try {
    const rows = await all<{ name: string }>(sql`select name from sqlite_master where name in (select value from json_each(${JSON.stringify(REQUIRED)}))`);
    const have = new Set(rows.map((r) => r.name));
    const lacking = REQUIRED.filter((n) => !have.has(n));
    out.db = lacking.length === 0 ? { ok: true } : { ok: false, detail: `Database migrations haven't been applied (missing ${lacking.join(", ")}). Run \`npm run deploy\` (it applies them) or \`wrangler d1 migrations apply DB --remote\`.` };
  } catch (e) {
    out.db = { ok: false, detail: `Can't reach the D1 database: ${(e as Error).message}` };
  }

  // Encryption: store a canary; if it no longer decrypts, OWNER_PASSPHRASE changed.
  try {
    const { source } = masterSecret();
    if (out.db.ok) {
      const row = await first<{ secret_enc: string }>(sql`select secret_enc from fin_settings where key = 'canary'`);
      if (!row) await exec(sql`insert into fin_settings (key, secret_enc) values ('canary', ${encrypt("ok")}) on conflict do nothing`);
      else decrypt(String(row.secret_enc));
    }
    out.encryption = { ok: true, detail: source };
  } catch (e) {
    const msg = (e as Error).message;
    out.encryption = { ok: false, detail: msg.includes("master secret") || msg.includes("too short") ? msg :
      "Encrypted data can't be read: OWNER_PASSPHRASE changed. Restore it, or re-enter provider keys and reconnect accounts." };
  }
  return out;
}

export async function ownerCount(): Promise<number> {
  return (await ownerExists()) ? 1 : 0;
}

/** Checks that need data (run for signed-in owners). */
export async function dataChecks() {
  const plaid = await providerConfig(plaidProvider);
  const nowMs = Date.now();
  const conns = await all<{ id: string; provider: string; institution_name: string | null; status: string; error: string | null; last_synced_at: string | null; syncing: number }>(sql`
    select id, provider, institution_name, status, error, last_synced_at, coalesce(sync_lease_until > ${nowMs}, 0) as syncing
    from fin_connections where status <> 'disconnected' order by created_at`);
  const mcp = (await getMcpUse(authEnv().DB).catch(() => ({ last: null }))).last;
  // Providers that need keys (Plaid, SnapTrade, ...) and have them. Providers without a configSchema (SimpleFIN, CSV, Demo) need none.
  const configured: { id: string; name: string }[] = [];
  for (const p of PROVIDERS) {
    if (p.configSchema && (await providerConfig(p)).config) configured.push({ id: p.id, name: p.name });
  }
  return {
    plaid: { configured: !!plaid.config, source: plaid.source, env: plaid.config?.env },
    configured,
    conns: conns.map((c) => ({ ...c, syncing: !!c.syncing })),
    mcp,
  };
}
