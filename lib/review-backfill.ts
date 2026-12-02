// One-time idempotent, marker-gated backfill marking historical first-import transactions as reviewed.
// Reads/writes internal state only in fin_settings (never fin_data, which is exposed via agent_data).
import { all, batch, sql, type Sql } from "./db";
import { getSetting, prefs } from "./settings";
import { isValidIsoDate } from "./transfers";

export const INITIAL_REVIEW_BACKFILL_KEY = "initial_review_backfill_v";
export const INITIAL_REVIEW_BACKFILL_VERSION = 1;

type AccountRow = {
  id: string;
  connection_id: string;
  created_at: string;
  last_synced_at: string | null;
  first_snap_date: string | null;
};

type SyncRunRow = {
  connection_id: string | null;
  finished_at: string;
  summary: string | null;
};

type SummaryEntry = {
  connection?: unknown;
  transactions?: { upserted?: unknown } | null;
};

function toLocalDate(iso: string, tz: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(d);
  } catch {
    return iso.slice(0, 10);
  }
}

function parseSummary(raw: string | null): SummaryEntry[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SummaryEntry[]) : [];
  } catch {
    return [];
  }
}

/**
 * Mark unreviewed transactions that arrived before or in each account's first sync as reviewed.
 * Runs at most once per version, gated by `initial_review_backfill_v` in `fin_settings`.
 */
export async function backfillInitialReviewed(opts?: { now?: string }): Promise<{ skipped: boolean; updated: number }> {
  const existingVersion = await getSetting<number>(INITIAL_REVIEW_BACKFILL_KEY);
  if (typeof existingVersion === "number" && existingVersion >= INITIAL_REVIEW_BACKFILL_VERSION) {
    return { skipped: true, updated: 0 };
  }

  const stamp = opts?.now ?? new Date().toISOString();
  const [{ timezone }, accounts, runs] = await Promise.all([
    prefs(),
    all<AccountRow>(sql`
      select a.id, a.connection_id, c.created_at, c.last_synced_at,
             (select min(b.date) from fin_balance_snapshots b where b.account_id = a.id) as first_snap_date
      from fin_accounts a
      join fin_connections c on c.id = a.connection_id`),
    all<SyncRunRow>(sql`
      select connection_id, finished_at, summary
      from fin_sync_runs
      where ok = 1 and finished_at is not null
      order by finished_at asc, id asc`),
  ]);

  const bestByConn = new Map<string, string>();
  const fallbackByConn = new Map<string, string>();

  for (const run of runs) {
    const entries = parseSummary(run.summary);
    if (run.connection_id && !fallbackByConn.has(run.connection_id)) {
      fallbackByConn.set(run.connection_id, run.finished_at);
    }
    for (const entry of entries) {
      if (typeof entry?.connection !== "string") continue;
      if (!fallbackByConn.has(entry.connection)) {
        fallbackByConn.set(entry.connection, run.finished_at);
      }
      const upserted = Number(entry.transactions?.upserted ?? 0);
      if (upserted > 0 && !bestByConn.has(entry.connection)) {
        bestByConn.set(entry.connection, run.finished_at);
      }
    }
  }

  const stmts: Sql[] = [];
  for (const a of accounts) {
    const runFinishedAt = bestByConn.get(a.connection_id) ?? fallbackByConn.get(a.connection_id);
    const connFirst = runFinishedAt
      ? { finishedAt: runFinishedAt, fromSyncRun: true }
      : { finishedAt: a.created_at, fromSyncRun: false };

    const baseDate = toLocalDate(connFirst.finishedAt, timezone);
    const cutoffDate =
      a.first_snap_date && isValidIsoDate(a.first_snap_date) && a.first_snap_date > baseDate
        ? a.first_snap_date
        : baseDate;

    if (connFirst.fromSyncRun && cutoffDate === baseDate) {
      stmts.push(sql`
        update fin_transactions
        set reviewed_at = ${stamp}
        where account_id = ${a.id}
          and reviewed_at is null
          and (date < ${cutoffDate} or updated_at <= ${connFirst.finishedAt})`);
    } else {
      stmts.push(sql`
        update fin_transactions
        set reviewed_at = ${stamp}
        where account_id = ${a.id}
          and reviewed_at is null
          and date < ${cutoffDate}`);
    }
  }

  const updateCount = stmts.length;
  stmts.push(sql`
    insert into fin_settings (key, value) values (${INITIAL_REVIEW_BACKFILL_KEY}, ${JSON.stringify(INITIAL_REVIEW_BACKFILL_VERSION)})
    on conflict (key) do update set value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`);

  const results = await batch(stmts);
  const updated = results
    .slice(0, updateCount)
    .reduce((sum, r) => sum + Number(r?.meta?.changes ?? 0), 0);

  return { skipped: false, updated };
}
