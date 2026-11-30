// D1 state for owner login: the owner row, passkeys, the setup-code throttle and the RESET_OWNER marker.
// Tables (migrations/0001_schema.sql, owned by the data layer): fin_owner, fin_passkeys, fin_settings (value = JSON text).
import { sha256hex } from "./core";
import type { AuthEnv, D1Like } from "./types";

export type PasskeyRow = {
  credential_id: string; user_id: string; public_key: string; counter: number; transports: string | null;
  device_type: string | null; backed_up: number; label: string | null; created_at: string; last_used_at: string | null;
};

export async function ownerId(db: D1Like): Promise<string | null> {
  const r = await db.prepare("select user_id from fin_owner limit 1").first<{ user_id: string }>();
  return r?.user_id ?? null;
}

export async function listPasskeys(db: D1Like): Promise<PasskeyRow[]> {
  return (await db.prepare("select * from fin_passkeys order by created_at, credential_id").all<PasskeyRow>()).results;
}

export async function getPasskey(db: D1Like, credentialId: string): Promise<PasskeyRow | null> {
  return db.prepare("select * from fin_passkeys where credential_id = ?1").bind(credentialId).first<PasskeyRow>();
}

export async function touchPasskey(db: D1Like, credentialId: string, counter: number) {
  await db.prepare("update fin_passkeys set counter = ?2, last_used_at = ?3 where credential_id = ?1")
    .bind(credentialId, counter, new Date().toISOString()).run();
}

/** Removes a passkey unless it is the last one (that would lock the owner out; RESET_OWNER is the recovery for that). */
export async function removePasskey(db: D1Like, credentialId: string): Promise<boolean> {
  const r = await db.prepare("delete from fin_passkeys where credential_id = ?1 and (select count(*) from fin_passkeys) > 1").bind(credentialId).run();
  return (r.meta.changes ?? 0) === 1;
}

export async function renamePasskey(db: D1Like, credentialId: string, label: string) {
  await db.prepare("update fin_passkeys set label = ?2 where credential_id = ?1").bind(credentialId, label.slice(0, 60)).run();
}

type NewPasskey = { credentialId: string; publicKey: string; counter: number; transports: string[]; deviceType: string; backedUp: boolean; label: string };

/**
 * Stores a passkey. With `claim` it also creates the owner row, atomically: the owner insert only happens while no
 * owner exists, and the passkey insert only happens if the owner row is `userId`. Two racing claims cannot both win.
 * Returns false when it lost the race (or the owner was reset in between).
 */
export async function savePasskey(db: D1Like, userId: string, pk: NewPasskey, claim: boolean): Promise<boolean> {
  const stmts = [];
  if (claim) stmts.push(db.prepare("insert into fin_owner (user_id) select ?1 where not exists (select 1 from fin_owner)").bind(userId));
  stmts.push(db.prepare(
    "insert into fin_passkeys (credential_id, user_id, public_key, counter, transports, device_type, backed_up, label) " +
    "select ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8 where exists (select 1 from fin_owner where user_id = ?2)",
  ).bind(pk.credentialId, userId, pk.publicKey, pk.counter, JSON.stringify(pk.transports), pk.deviceType, pk.backedUp ? 1 : 0, pk.label.slice(0, 60)));
  const res = await db.batch(stmts);
  return (res[res.length - 1].meta.changes ?? 0) === 1;
}

// ---- setup-code throttle ----
export const SETUP_MAX_ATTEMPTS = 5;
export const SETUP_WINDOW_MS = 15 * 60_000;

/**
 * Counts one setup-code attempt *before* the code is compared, atomically, so parallel guesses cannot slip past the
 * limit. Returns false when the limit is exceeded. A correct code clears the counter (`clearSetupAttempts`).
 */
export async function reserveSetupAttempt(db: D1Like, now = Date.now()): Promise<boolean> {
  const r = await db.prepare(
    `insert into fin_settings (key, value) values ('setup_fail', json_object('n', 1, 'since', ?1))
     on conflict (key) do update set value = case
       when json_extract(value, '$.since') <= ?2 then json_object('n', 1, 'since', ?1)
       else json_set(value, '$.n', json_extract(value, '$.n') + 1) end
     returning json_extract(value, '$.n') as n`,
  ).bind(now, now - SETUP_WINDOW_MS).first<{ n: number }>();
  return (r?.n ?? 1) <= SETUP_MAX_ATTEMPTS;
}
export async function clearSetupAttempts(db: D1Like) {
  await db.prepare("delete from fin_settings where key = 'setup_fail'").run();
}

// ---- RESET_OWNER recovery ----
let resetChecked = "";
/**
 * "If you can redeploy, you're the owner": a RESET_OWNER secret value this database has not seen wipes the owner and
 * all passkeys (once per value). The wipe is conditional inside one transaction, so a stale isolate cannot wipe an
 * owner who claimed after the reset. Existing sessions and OAuth grants die with the owner id.
 */
export async function maybeReset(env: Pick<AuthEnv, "DB" | "RESET_OWNER">): Promise<boolean> {
  if (!env.RESET_OWNER) return false;
  const h = JSON.stringify(await sha256hex("openbursar-reset\0" + env.RESET_OWNER)); // stored as JSON text
  if (resetChecked === h) return false;
  const unseen = "coalesce((select value from fin_settings where key = 'reset_applied'), '') <> ?1";
  const res = await env.DB.batch([
    env.DB.prepare(`delete from fin_passkeys where ${unseen}`).bind(h),
    env.DB.prepare(`delete from fin_owner where ${unseen}`).bind(h),
    env.DB.prepare(`insert into fin_settings (key, value) values ('reset_applied', ?1) on conflict (key) do update set value = excluded.value`).bind(h),
  ]);
  resetChecked = h;
  return (res[1].meta.changes ?? 0) > 0;
}
/** Test hook: forget the per-isolate memo. */
export const _forgetResetMemo = () => { resetChecked = ""; };

// ---- MCP usage ----
/** Records that an MCP client used the server. Throttled to one write per client per minute by the caller's `minute`. */
export async function recordMcpUse(db: D1Like, clientId: string | undefined, grantId: string | undefined, label: string, now = new Date()) {
  const at = new Date(Math.floor(now.getTime() / 60000) * 60000).toISOString();
  const stmts = [
    db.prepare("insert into fin_settings (key, value) values ('mcp_last_used', ?1) on conflict (key) do update set value = excluded.value")
      .bind(JSON.stringify({ at, client: label })),
  ];
  if (grantId) {
    stmts.push(db.prepare("insert into fin_settings (key, value) values (?1, ?2) on conflict (key) do update set value = excluded.value")
      .bind(`mcp_used:${grantId}`, JSON.stringify({ at, client: clientId ?? null })));
  }
  await db.batch(stmts);
}
export async function getMcpUse(db: D1Like): Promise<{ last: { at: string; client?: string } | null; byGrant: Record<string, string> }> {
  const rows = (await db.prepare("select key, value from fin_settings where key = 'mcp_last_used' or key like 'mcp_used:%'").all<{ key: string; value: string }>()).results;
  let last: { at: string; client?: string } | null = null;
  const byGrant: Record<string, string> = {};
  for (const r of rows) {
    try {
      const v = JSON.parse(r.value) as { at: string; client?: string };
      if (r.key === "mcp_last_used") last = v; else byGrant[r.key.slice("mcp_used:".length)] = v.at;
    } catch { /* ignore a corrupt row */ }
  }
  return { last, byGrant };
}
