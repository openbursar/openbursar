// Owner-session write path for per-transaction choices (K1): manual category and review state. Never exposed through
// MCP or the agent views; callers are owner-authenticated web routes only. Sync never writes category_user, and sets
// reviewed_at on insert only during an account's first transaction import (updates never overwrite reviewed_at).
//
// Both setters take at most MAX_BATCH items, reject duplicate ids, report ids that do not exist in `unknown` (skipped),
// and return `previous` (the values just before the write) so the UI can offer undo. Every write of one call is one
// db.batch (one transaction).
import { all, batch, first, inList, sql, type Sql } from "./db";
import { TO_REVIEW, TX_FLAT } from "./queries";

export const MAX_BATCH = 100;

function checkIds(ids: unknown[]): string[] {
  if (ids.length > MAX_BATCH) throw new Error(`At most ${MAX_BATCH} transactions per request.`);
  if (!ids.every((id) => typeof id === "string" && id.length > 0 && id.length <= 64)) throw new Error("Invalid transaction id.");
  if (new Set(ids).size !== ids.length) throw new Error("Duplicate transaction ids.");
  return ids as string[];
}

/** Set (or, with key null, clear) the manual category of up to 100 transactions. Unknown category keys throw before any write. */
export async function setTransactionCategories(items: { id: string; key: string | null }[]):
  Promise<{ updated: number; unknown: string[]; previous: { id: string; key: string | null }[] }> {
  if (!Array.isArray(items)) throw new Error("Expected a list of transactions.");
  const ids = checkIds(items.map((i) => i?.id));
  if (!items.every((i) => i.key === null || (typeof i.key === "string" && i.key.length > 0))) throw new Error("Invalid category key.");
  const keys = [...new Set(items.map((i) => i.key).filter((k): k is string => k !== null))];
  if (keys.length) {
    const known = new Set((await all<{ key: string }>(sql`select key from fin_categories where key in ${inList(keys)}`)).map((r) => r.key));
    const bad = keys.filter((k) => !known.has(k));
    if (bad.length) throw new Error(`Unknown category: ${bad[0].slice(0, 60)}`);
  }
  if (!ids.length) return { updated: 0, unknown: [], previous: [] };
  // `found` / `previous` are read outside the write transaction (accepted for a single-owner app): with two tabs open an
  // undo built from `previous` can be stale and restore an older value.
  const found = await all<{ id: string; category_user: string | null }>(sql`select id, category_user from fin_transactions where id in ${inList(ids)}`);
  const prior = new Map(found.map((r) => [r.id, r.category_user]));
  const unknown = ids.filter((id) => !prior.has(id));
  const rows = items.filter((i) => prior.has(i.id)).map((i) => ({ id: i.id, key: i.key }));
  if (rows.length) {
    const stmts: Sql[] = [];
    if (keys.length) {
      // Re-check inside the batch so a concurrent deleteCategory cannot leave a dangling category_user.
      stmts.push(sql`insert into fin_categories (key, label, kind, slot, position, builtin)
        select 'k1_guard', '', 'spend', 0, 0, 0
        where exists (select 1 from json_each(${JSON.stringify(keys)}) k where not exists (select 1 from fin_categories c where c.key = k.value))`);
    }
    stmts.push(sql`update fin_transactions set category_user = o.k
      from (select json_extract(value, '$.id') as id, json_extract(value, '$.key') as k from json_each(${JSON.stringify(rows)})) o
      where o.id = fin_transactions.id`);
    await batch(stmts);
  }
  return { updated: rows.length, unknown, previous: rows.map((r) => ({ id: r.id, key: prior.get(r.id) ?? null })) };
}

/** Mark up to 100 transactions reviewed (reviewed_at = now) or not reviewed (NULL). */
export async function setTransactionsReviewed(ids: string[], reviewed: boolean):
  Promise<{ updated: number; unknown: string[]; previous: { id: string; reviewed_at: string | null }[] }> {
  if (!Array.isArray(ids)) throw new Error("Expected a list of transaction ids.");
  if (typeof reviewed !== "boolean") throw new Error("Reviewed must be true or false.");
  checkIds(ids);
  if (!ids.length) return { updated: 0, unknown: [], previous: [] };
  // `found` / `previous` are read outside the write transaction (accepted for a single-owner app): with two tabs open an
  // undo built from `previous` can be stale and restore an older value.
  const found = await all<{ id: string; reviewed_at: string | null }>(sql`select id, reviewed_at from fin_transactions where id in ${inList(ids)}`);
  const have = new Set(found.map((r) => r.id));
  const unknown = ids.filter((id) => !have.has(id));
  const foundIds = ids.filter((id) => have.has(id));
  if (foundIds.length) {
    await batch([sql`update fin_transactions set reviewed_at = ${reviewed ? new Date().toISOString() : null} where id in ${inList(foundIds)}`]);
  }
  const byId = new Map(found.map((r) => [r.id, r.reviewed_at]));
  return { updated: foundIds.length, unknown, previous: foundIds.map((id) => ({ id, reviewed_at: byId.get(id) ?? null })) };
}

/** Transactions waiting for review (see TO_REVIEW in lib/queries.ts). */
export async function countUnreviewed(): Promise<number> {
  const r = await first<{ n: number }>(sql`select count(*) as n from ${TX_FLAT} where ${TO_REVIEW}`);
  return Number(r?.n ?? 0);
}
