import postgres from "postgres";
import { env } from "./env";
import { deriveKey } from "./crypto";

const g = globalThis as unknown as { _sql?: postgres.Sql; _ro?: postgres.Sql };

// Return DATE as 'YYYY-MM-DD' strings and NUMERIC as JS numbers.
const types = {
  date: { to: 1082, from: [1082], serialize: (x: string) => x, parse: (x: string) => x },
  numeric: { to: 1700, from: [1700], serialize: (x: number) => String(x), parse: (x: string) => Number(x) },
};

// The sandbox returns count(*) etc. as numbers too (bigint strings would render as text in tables).
const readerTypes = {
  ...types,
  bigint: { to: 20, from: [20], serialize: (x: unknown) => String(x), parse: (x: string) => (Number.isSafeInteger(Number(x)) ? Number(x) : x) },
};

function connect(urlStr: string, max: number, override?: { user: string; password: string }) {
  const u = new URL(urlStr);
  // Strip params postgres.js would forward to the server as runtime settings.
  for (const p of ["supa", "sslmode", "pgbouncer"]) u.searchParams.delete(p);
  if (override) {
    u.username = override.user;
    u.password = override.password;
  }
  const local = ["localhost", "127.0.0.1"].includes(u.hostname);
  return postgres(u.toString(), {
    prepare: false, // Supavisor transaction mode
    max,
    idle_timeout: 20,
    ssl: local ? false : "require",
    types: override ? readerTypes : types,
    transform: { undefined: null },
    onnotice: () => {},
  });
}

export function db() {
  g._sql ??= connect(env.databaseUrl, 3);
  return g._sql as postgres.Sql<{ date: string; numeric: number }>;
}

/** Separate login as the sandboxed agent_reader role (Supavisor user format: "<role>.<project_ref>"). */
function dbReader() {
  if (!g._ro) {
    const u = new URL(env.databaseUrl);
    const user = decodeURIComponent(u.username);
    const ref = user.includes(".") ? user.slice(user.indexOf(".") + 1) : "";
    const password = deriveKey("agent_reader").toString("hex");
    g._ro = connect(env.databaseUrl, 2, { user: ref ? `agent_reader.${ref}` : "agent_reader", password });
  }
  return g._ro;
}

export type Row = Record<string, unknown>;

/** A typed bind parameter: the value is sent to Postgres as a real bind parameter ($1, $2, ...), never spliced into SQL. */
export type BindParam = { type: "text" | "number" | "date"; value: string | number | null };
const OID = { text: 25, number: 1700, date: 1082 } as const;

/**
 * Run an agent-supplied SELECT in a read-only sandbox (agent_reader role, agent.* views only).
 * `params` are bound as $1, $2, ... (typed, so `$1` needs no cast); values never touch the SQL text.
 */
export async function readonlyQuery(query: string, maxRows = 500, params: BindParam[] = []): Promise<{ rows: Row[]; truncated: boolean }> {
  const q = query.trim().replace(/;+\s*$/, "");
  if (!/^(select|with)\b/i.test(q)) throw new Error("Only a single SELECT (or WITH ... SELECT) statement is allowed.");
  if (q.includes(";")) throw new Error("Only a single statement is allowed.");
  const rows = await dbReader().begin("read only", async (tx) => {
    await tx`set local statement_timeout = '5s'`;
    await tx`set local search_path = agent`;
    const bound = params.map((p) => tx.typed(p.value as never, OID[p.type]));
    return tx.unsafe(`select * from (${q}) as q limit ${maxRows + 1}`, bound as never[]);
  });
  const list = rows as unknown as Row[];
  return { rows: list.slice(0, maxRows), truncated: list.length > maxRows };
}
