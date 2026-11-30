// In-process scheduler and database backup for the Node entry (docs/extensibility.md section 10).
//
// Staleness, not wall clock: every tick asks "has a `cron` run started in the last 20 h?" and syncs if not. A fixed
// time of day is missed whenever the machine sleeps; a periodic check catches up as soon as it wakes. The clock is
// injectable so tests can jump days without waiting.
import { mkdirSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { first, sql, type Env, type ExecutionContext } from "../db";
import { runScheduledSync } from "../sync";
import { openNodeSqlite } from "./node-sqlite";
import type { WaitUntilTracker } from "./wait-until";

export const STALE_MS = 20 * 3_600_000;
export const TICK_MS = 15 * 60_000;

export type SchedulerOptions = {
  env: Env;
  /** Tracker whose `drain()` shutdown awaits; the sync is registered on it so SIGTERM lets the batch commit. */
  bg: WaitUntilTracker;
  /** Default `process.env.OB_SYNC !== "off"`. */
  enabled?: boolean;
  /** Injected clock (epoch ms). */
  now?: () => number;
  staleMs?: number;
  tickMs?: number;
  /** Override the sync (tests); default is the Worker's `runScheduledSync`, run inline. */
  run?: (env: Env, ctx: ExecutionContext) => Promise<unknown>;
  log?: (msg: string) => void;
};

export type Scheduler = {
  /** One staleness check; resolves when the sync it started (if any) has finished. True if a sync ran. */
  tick(): Promise<boolean>;
  /** Run a tick now and then every `tickMs`. No-op when disabled. */
  start(): void;
  /** Stop ticking. A sync already running is not cancelled; it is registered on `bg`, so `bg.drain()` awaits it. */
  stop(): void;
};

export function createScheduler(o: SchedulerOptions): Scheduler {
  const enabled = o.enabled ?? process.env.OB_SYNC !== "off";
  const now = o.now ?? Date.now;
  const staleMs = o.staleMs ?? STALE_MS;
  const log = o.log ?? ((m) => console.log(m));
  const run = o.run ?? ((env, ctx) => runScheduledSync(env, ctx, { inline: true }));
  let lastStart = -Infinity; // this process's own record, on the injected clock
  let inflight: Promise<boolean> | undefined;
  let timer: NodeJS.Timeout | undefined;

  async function check(): Promise<boolean> {
    const row = await first<{ started_at: string }>(sql`select started_at from fin_sync_runs where kind = 'cron' order by started_at desc limit 1`);
    const last = Math.max(lastStart, row ? Date.parse(row.started_at) : -Infinity);
    if (now() - last < staleMs) return false;
    lastStart = now();
    // runScheduledSync hands its work to ctx.waitUntil; collect it so this tick can await it, and register it with the
    // process tracker so shutdown drains it too.
    const mine: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => { mine.push(p); o.bg.ctx.waitUntil(p); }, passThroughOnException() {} } as unknown as ExecutionContext;
    log("scheduler: last cron sync is stale, syncing");
    await run(o.env, ctx);
    await Promise.allSettled(mine);
    return true;
  }

  const tick = () => {
    if (!enabled) return Promise.resolve(false);
    if (inflight) return inflight; // never overlap
    const p = check().catch((e) => { console.error("scheduler tick failed:", (e as Error).message); return false; }).finally(() => { if (inflight === p) inflight = undefined; });
    inflight = p;
    o.bg.ctx.waitUntil(p);
    return p;
  };

  return {
    tick,
    start() {
      if (!enabled || timer) return;
      void tick();
      timer = setInterval(() => void tick(), o.tickMs ?? TICK_MS);
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = undefined;
    },
  };
}

// ---------- backup ----------

const pad = (n: number) => String(n).padStart(2, "0");
export const backupStamp = (d = new Date()) =>
  `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;

/** Consistent snapshot of a live SQLite file (`VACUUM INTO`, WAL-safe). Refuses to overwrite. Returns the file written. */
export function backupDatabase(dbPath: string, dest?: string, now = new Date()): string {
  if (!existsSync(dbPath)) throw new Error(`No database at ${dbPath}.`);
  const out = resolve(dest ?? join(dirname(dbPath), "backups", `openbursar-${backupStamp(now)}.db`));
  if (existsSync(out)) throw new Error(`${out} already exists; refusing to overwrite.`);
  mkdirSync(dirname(out), { recursive: true });
  const db = openNodeSqlite(dbPath, { wal: false });
  try {
    db.raw.prepare("VACUUM INTO ?").run(out);
  } finally {
    db.close();
  }
  return out;
}

/** `node server.mjs backup [file]`: returns an exit code. */
export function runBackupCommand(args: string[], env: Record<string, string | undefined> = process.env): number {
  try {
    const out = backupDatabase(env.OB_DB_PATH ?? "/data/openbursar.db", args[0]);
    console.log(`backup written: ${out}`);
    return 0;
  } catch (e) {
    console.error(`backup failed: ${(e as Error).message}`);
    return 1;
  }
}
