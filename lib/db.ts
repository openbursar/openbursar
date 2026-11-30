// D1 access. One accessor that works in every runtime this code runs in:
//   * inside Next request handlers / server components on Workers (OpenNext puts the context on globalThis),
//   * in `next dev` (initOpenNextCloudflareForDev in next.config.ts),
//   * in the Worker entry (src/worker.ts calls bindEnv(env) first thing in fetch()/scheduled()),
//   * in tests and scripts (bindEnv({ DB, ... }) with a local D1 from wrangler's getPlatformProxy).
import { getCloudflareContext } from "@opennextjs/cloudflare";
import type { D1Database, D1PreparedStatement, ExecutionContext, Fetcher, KVNamespace } from "@cloudflare/workers-types";
import { SqlRejected, validateSelect } from "./sql-sandbox";

export type { D1Database, D1PreparedStatement, ExecutionContext };

/** Worker bindings and secrets. Optional entries are plain vars/secrets users may set. */
export type Env = {
  DB: D1Database;
  OAUTH_KV: KVNamespace;
  /** The one deploy-time secret: setup code (typed once at claim time) and root of the encryption key (HKDF). */
  OWNER_PASSPHRASE: string;
  /** Change to any new value to wipe the owner and passkeys (recovery). */
  RESET_OWNER?: string;
  /** Static assets binding (OpenNext). */
  ASSETS?: Fetcher;
  /** Optional service binding to this same worker; cron fans out through it (see runScheduledSync). */
  SELF?: Fetcher;
  /** Public origin override (custom domain). */
  BASE_URL?: string;
  PLAID_CLIENT_ID?: string;
  PLAID_SECRET?: string;
  PLAID_ENV?: string;
  PLAID_REDIRECT_URI?: string;
  PLAID_COUNTRY_CODES?: string;
  PLAID_LANGUAGE?: string;
};

let bound: Env | undefined;

/** Call at the top of fetch()/scheduled() in the Worker entry (and in tests). Bindings are constant per isolate. */
export function bindEnv(env: Env | Record<string, unknown>) {
  bound = env as Env;
}

/** The current Env, or undefined outside any request (e.g. at module scope or in unit tests that need none). */
export function tryGetEnv(): Env | undefined {
  if (bound) return bound;
  try {
    return getCloudflareContext().env as unknown as Env;
  } catch {
    return undefined;
  }
}

export function getEnv(): Env {
  const e = tryGetEnv();
  if (!e) throw new Error("No Cloudflare bindings available. Call bindEnv(env) first, or run under OpenNext / `next dev` / wrangler.");
  return e;
}

export const db = (): D1Database => getEnv().DB;

// ---------- a tiny SQL builder: tagged templates with composable fragments ----------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Row = Record<string, any>;

/** A SQL fragment with positional (?) parameters. Nest fragments freely; values are always bound, never spliced. */
export class Sql {
  constructor(readonly text: string, readonly params: unknown[]) {}
}

/** Bindable value normalisation: booleans become 0/1, undefined becomes NULL, Date becomes ISO text. */
export function bindable(v: unknown): string | number | null | ArrayBuffer {
  if (v === undefined || v === null) return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new Error("Cannot bind a non-finite number.");
    return v;
  }
  if (typeof v === "string" || v instanceof ArrayBuffer) return v;
  throw new Error(`Cannot bind a ${typeof v} (use json() for JSON text, inList() for lists).`);
}

export function sql(strings: TemplateStringsArray, ...values: unknown[]): Sql {
  let text = strings[0];
  const params: unknown[] = [];
  values.forEach((v, i) => {
    if (v instanceof Sql) {
      text += v.text;
      params.push(...v.params);
    } else {
      text += "?";
      params.push(bindable(v));
    }
    text += strings[i + 1];
  });
  return new Sql(text, params);
}

export const empty = new Sql("", []);
/** Trusted literal SQL (identifiers/keywords chosen by code, never user input). */
export const raw = (text: string) => new Sql(text, []);
export const json = (v: unknown): string | null => (v === undefined || v === null ? null : JSON.stringify(v));
/** `in <list>` of any length with ONE bound parameter (D1 allows at most 100 per statement). Use as: where id in ${inList(ids)} */
export const inList = (xs: unknown[]) => new Sql("(select value from json_each(?))", [JSON.stringify(xs)]);

export function prepare(q: Sql, d: D1Database = db()): D1PreparedStatement {
  return d.prepare(q.text).bind(...q.params);
}
export async function all<T = Row>(q: Sql): Promise<T[]> {
  return (await prepare(q).all<T>()).results ?? [];
}
export async function first<T = Row>(q: Sql): Promise<T | undefined> {
  return (await prepare(q).first<T>()) ?? undefined;
}
/** Run a write; returns the number of rows changed. */
export async function exec(q: Sql): Promise<number> {
  const r = await prepare(q).run();
  return r.meta?.changes ?? 0;
}
/** Statements run as ONE implicit transaction: all commit or none. */
export async function batch(qs: (Sql | D1PreparedStatement)[]) {
  const d = db();
  return d.batch(qs.map((q) => (q instanceof Sql ? prepare(q, d) : q)));
}

// ---------- read-only agent sandbox ----------

/** A typed bind parameter for saved queries. */
export type BindParam = { type: "text" | "number" | "date"; value: string | number | null };

/**
 * Run an agent-supplied SELECT. The query is validated by lib/sql-sandbox.ts (single SELECT over agent_* views),
 * wrapped in a row-limited subselect, and parameters ($1.. in the SQL) are bound as real parameters.
 */
export async function readonlyQuery(query: string, maxRows = 500, params: BindParam[] = []): Promise<{ rows: Row[]; truncated: boolean }> {
  const v = validateSelect(query, { params: params.length > 0 });
  if (v.maxParam > params.length) throw new SqlRejected(`The SQL uses $${v.maxParam} but only ${params.length} parameter(s) were supplied.`);
  const values = params.slice(0, v.maxParam).map((p) => bindable(p.value));
  const wrapped = `select * from (${v.sql}) as q limit ${Math.max(1, Math.floor(maxRows)) + 1}`;
  const list = (await db().prepare(wrapped).bind(...values).all<Row>()).results ?? [];
  return { rows: list.slice(0, maxRows), truncated: list.length > maxRows };
}
