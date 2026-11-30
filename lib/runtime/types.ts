// The runtime contract: the minimal D1-compatible SQL subset and the KV subset the app (and
// @cloudflare/workers-oauth-provider) actually use. Cloudflare's D1Database / KVNamespace satisfy these structurally,
// so the Worker passes its bindings unchanged; other targets implement them (node-sqlite.ts, sql-kv.ts).

/** Values the app binds (lib/db.ts `bindable` normalises everything to these). */
export type SqlValue = string | number | null | ArrayBuffer;

export interface SqlMeta {
  /** Rows written by the statement (0 for a pure read). */
  changes?: number;
  last_row_id?: number;
  /** D1 only (billing metric); adapters that cannot measure it omit it. */
  rows_read?: number;
  [k: string]: unknown;
}

export interface SqlResult<T = unknown> {
  results: T[];
  success: boolean;
  meta: SqlMeta;
}

export interface SqlStmt {
  /** Positional parameters, `?` or `?NNN`. Returns a statement bound to the values (D1 semantics). */
  bind(...values: unknown[]): SqlStmt;
  all<T = Record<string, unknown>>(): Promise<SqlResult<T>>;
  /** First row, or null. With a column name: that column's value (null if no row; throws if the column is absent). */
  first<T = Record<string, unknown>>(): Promise<T | null>;
  first<T = unknown>(column: string): Promise<T | null>;
  run(): Promise<SqlResult>;
  /** Rows as arrays (the code base does not use it today; D1 has it, adapters may omit it). */
  raw?<T = unknown[]>(): Promise<T[]>;
}

export interface SqlDb {
  prepare(sql: string): SqlStmt;
  /** Atomic: every statement commits, or none does (and the error propagates). */
  batch<T = unknown>(statements: SqlStmt[]): Promise<SqlResult<T>[]>;
  /** Multi-statement script without parameters. Optional; only scripts/tests use it. */
  exec?(sql: string): Promise<unknown>;
  /**
   * Optional: run a (validated) read-only statement somewhere it can be cancelled, rejecting after `timeoutMs`. Present
   * only on adapters whose engine is synchronous in-process (node:sqlite); D1 does not need it.
   */
  readonly?(sql: string, params: unknown[], timeoutMs: number): Promise<Record<string, unknown>[]>;
}

export interface KvListKey {
  name: string;
  /** Unix seconds. */
  expiration?: number;
  metadata?: unknown;
}
export interface KvListResult {
  keys: KvListKey[];
  list_complete: boolean;
  cursor?: string;
}
export interface KvPutOptions {
  /** Absolute unix seconds. */
  expiration?: number;
  /** Seconds from now. */
  expirationTtl?: number;
  /** JSON-serialisable; returned by list(). */
  metadata?: unknown;
}

/** The subset of KVNamespace that workers-oauth-provider and our code use. */
export interface KvStore {
  get(key: string): Promise<string | null>;
  get(key: string, type: "text"): Promise<string | null>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  get(key: string, type: "json"): Promise<any>;
  get(key: string, options: { type: "text" }): Promise<string | null>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  get(key: string, options: { type: "json" }): Promise<any>;
  put(key: string, value: string, options?: KvPutOptions): Promise<void>;
  delete(key: string): Promise<void>;
  list(options?: { prefix?: string; limit?: number; cursor?: string }): Promise<KvListResult>;
}
