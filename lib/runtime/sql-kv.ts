// KvStore backed by the SQL database itself (table fin_kv, migrations/0005_kv.sql). For targets without a KV service
// (Node/Docker, Vercel + Turso). Semantics follow Workers KV: keys expire at an absolute time, list() is ordered by
// key and paged with an opaque cursor, and list() returns the metadata given at put().
import type { KvListResult, KvPutOptions, KvStore, SqlDb } from "./types";

type Row = { key: string; value: string; metadata: string | null; expires_at: number | null };
const DEFAULT_LIST_LIMIT = 1000;

export class SqlKv implements KvStore {
  private lastPurge = 0;
  constructor(private db: SqlDb, private now: () => number = Date.now) {}

  private nowSec() { return Math.floor(this.now() / 1000); }

  get(key: string): Promise<string | null>;
  get(key: string, type: "text"): Promise<string | null>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  get(key: string, type: "json"): Promise<any>;
  get(key: string, options: { type: "text" }): Promise<string | null>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  get(key: string, options: { type: "json" }): Promise<any>;
  async get(key: string, arg?: "text" | "json" | { type?: "text" | "json" }): Promise<unknown> {
    const type = typeof arg === "string" ? arg : arg?.type ?? "text";
    const v = await this.db.prepare("select value from fin_kv where key = ?1 and (expires_at is null or expires_at > ?2)").bind(key, this.nowSec()).first<string>("value");
    if (v === null) return null;
    return type === "json" ? JSON.parse(v) : v;
  }

  async put(key: string, value: string, options: KvPutOptions = {}): Promise<void> {
    if (typeof value !== "string") throw new Error("SqlKv stores strings only.");
    const expiresAt = options.expiration ?? (options.expirationTtl !== undefined ? this.nowSec() + options.expirationTtl : null);
    const metadata = options.metadata === undefined ? null : JSON.stringify(options.metadata);
    await this.db.prepare(
      "insert into fin_kv (key, value, metadata, expires_at) values (?1, ?2, ?3, ?4) " +
      "on conflict (key) do update set value = excluded.value, metadata = excluded.metadata, expires_at = excluded.expires_at",
    ).bind(key, value, metadata, expiresAt).run();
    await this.purgeSometimes();
  }

  async delete(key: string): Promise<void> {
    await this.db.prepare("delete from fin_kv where key = ?1").bind(key).run();
  }

  async list(options: { prefix?: string; limit?: number; cursor?: string } = {}): Promise<KvListResult> {
    const limit = Math.max(1, Math.min(options.limit ?? DEFAULT_LIST_LIMIT, DEFAULT_LIST_LIMIT));
    const prefix = options.prefix ?? "";
    // Cursor = last key returned (opaque to callers). Prefix range works on the primary-key index (BINARY collation).
    const after = options.cursor ? Buffer.from(options.cursor, "base64url").toString("utf8") : null;
    const rows = (await this.db.prepare(
      "select key, metadata, expires_at from fin_kv where key >= ?1 and key < ?2 and (?3 is null or key > ?3) " +
      "and (expires_at is null or expires_at > ?4) order by key limit ?5",
    ).bind(prefix, prefix + "\u{10FFFF}", after, this.nowSec(), limit + 1).all<Row>()).results;
    const page = rows.slice(0, limit);
    const keys = page.map((r) => ({
      name: r.key,
      ...(r.expires_at !== null ? { expiration: r.expires_at } : {}),
      ...(r.metadata !== null ? { metadata: JSON.parse(r.metadata) } : {}),
    }));
    if (rows.length > limit) return { keys, list_complete: false, cursor: Buffer.from(page[page.length - 1].key, "utf8").toString("base64url") };
    return { keys, list_complete: true };
  }

  /** Expired rows are invisible to reads; reclaim them at most once a minute. */
  private async purgeSometimes() {
    const t = this.now();
    if (t - this.lastPurge < 60_000) return;
    this.lastPurge = t;
    await this.db.prepare("delete from fin_kv where expires_at is not null and expires_at <= ?1").bind(this.nowSec()).run();
  }
}
