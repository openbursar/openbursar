// SqlDb over Node's built-in node:sqlite (Node >= 22.5, no native npm dependency). Mirrors the D1 binding API and
// result shapes so lib/db.ts and the auth store run unchanged. Import this ONLY from Node entry points (never from
// the Worker bundle).
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { ReadonlyWorker } from "./readonly-worker";
import type { SqlDb, SqlResult, SqlStmt, SqlValue } from "./types";

export type NodeSqliteOptions = { /** Default true. */ wal?: boolean; /** Statement cache size (default 256). */ cacheSize?: number };

function toParam(v: unknown): string | number | null | Uint8Array {
  if (v === undefined || v === null) return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "number" || typeof v === "string") return v;
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
  throw new Error(`Cannot bind a ${typeof v}.`);
}

/** node returns blobs as Uint8Array and rows with a null prototype; D1 gives ArrayBuffer and plain objects. */
function fromRow(r: Record<string, unknown>): Record<string, unknown> {
  const o: Record<string, unknown> = {};
  for (const k of Object.keys(r)) {
    const v = r[k];
    o[k] = v instanceof Uint8Array ? v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) : v;
  }
  return o;
}

export class NodeSqliteDb implements SqlDb {
  readonly raw: DatabaseSync;
  private cache = new Map<string, StatementSync>();
  private totalChanges: StatementSync;
  private lastId: StatementSync;
  private cacheSize: number;
  private ro?: ReadonlyWorker;
  /** Defined only for file databases (a worker cannot open another connection to ":memory:"). */
  readonly?: SqlDb["readonly"];

  constructor(path = ":memory:", opts: NodeSqliteOptions = {}) {
    this.raw = new DatabaseSync(path);
    this.cacheSize = opts.cacheSize ?? 256;
    this.raw.exec("PRAGMA foreign_keys = ON");
    if (opts.wal !== false && path !== ":memory:") this.raw.exec("PRAGMA journal_mode = WAL");
    this.raw.exec("PRAGMA busy_timeout = 5000");
    this.totalChanges = this.raw.prepare("select total_changes() as n");
    this.lastId = this.raw.prepare("select last_insert_rowid() as n");
    if (path !== ":memory:" && path !== "") {
      this.readonly = (sql, params, timeoutMs) => (this.ro ??= new ReadonlyWorker(path)).query(sql, params, timeoutMs);
    }
  }

  /** @internal */
  stmt(sql: string): StatementSync {
    let s = this.cache.get(sql);
    if (s) { this.cache.delete(sql); this.cache.set(sql, s); return s; }
    s = this.raw.prepare(sql);
    this.cache.set(sql, s);
    if (this.cache.size > this.cacheSize) this.cache.delete(this.cache.keys().next().value as string);
    return s;
  }
  /** @internal */
  changesNow(): number { return (this.totalChanges.get() as { n: number }).n; }
  /** @internal */
  lastRowId(): number { return (this.lastId.get() as { n: number }).n; }

  prepare(sql: string): SqlStmt {
    return new NodeStmt(this, sql, []);
  }

  async batch<T = unknown>(statements: SqlStmt[]): Promise<SqlResult<T>[]> {
    const list = statements as NodeStmt[];
    for (const s of list) if (!(s instanceof NodeStmt) || s.db !== this) throw new Error("batch(): statements must come from this database");
    this.raw.exec("BEGIN IMMEDIATE");
    try {
      const out = list.map((s) => s.execSync<T>());
      this.raw.exec("COMMIT");
      return out;
    } catch (e) {
      try { this.raw.exec("ROLLBACK"); } catch { /* already rolled back by SQLite */ }
      throw e;
    }
  }

  async exec(sql: string) {
    this.raw.exec(sql);
    return { count: 0, duration: 0 };
  }

  close() { void this.ro?.close(); this.raw.close(); }
}

class NodeStmt implements SqlStmt {
  constructor(readonly db: NodeSqliteDb, private sql: string, private params: unknown[]) {}

  bind(...values: unknown[]): SqlStmt {
    return new NodeStmt(this.db, this.sql, values);
  }

  /** Synchronous core shared by all()/run()/first() and batch(). */
  execSync<T>(): SqlResult<T> {
    const st = this.db.stmt(this.sql);
    const p = this.params.map(toParam) as SqlValue[] as never[];
    const before = this.db.changesNow();
    let results: T[] = [];
    if (st.columns().length > 0) results = (st.all(...p) as Record<string, unknown>[]).map(fromRow) as T[];
    else st.run(...p);
    const changes = this.db.changesNow() - before;
    return { results, success: true, meta: { changes, last_row_id: changes > 0 ? this.db.lastRowId() : 0, rows_read: undefined } };
  }

  async all<T = Record<string, unknown>>(): Promise<SqlResult<T>> { return this.execSync<T>(); }
  async run(): Promise<SqlResult> { return this.execSync(); }
  async first<T = unknown>(column?: string): Promise<T | null> {
    const row = this.execSync<Record<string, unknown>>().results[0];
    if (!row) return null;
    if (column === undefined) return row as T;
    if (!(column in row)) throw new Error(`D1_ERROR: No such column: ${column}`);
    return row[column] as T;
  }
  async raw<T = unknown[]>(): Promise<T[]> {
    const st = this.db.stmt(this.sql);
    st.setReadBigInts(false);
    return (st.all(...(this.params.map(toParam) as never[])) as Record<string, unknown>[]).map((r) => Object.values(fromRow(r))) as T[];
  }
}

/** Open (creating if needed) a SQLite file, or ":memory:". Run migrations separately (lib/runtime/migrate.ts). */
export function openNodeSqlite(path = ":memory:", opts?: NodeSqliteOptions): NodeSqliteDb {
  return new NodeSqliteDb(path, opts);
}
