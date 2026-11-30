import { createHmac } from "node:crypto";
import postgres from "postgres";
import { env } from "./env";

const g = globalThis as unknown as { _sql?: postgres.Sql; _ro?: postgres.Sql };

// Return DATE as 'YYYY-MM-DD' strings and NUMERIC as JS numbers.
const types = {
  date: { to: 1082, from: [1082], serialize: (x: string) => x, parse: (x: string) => x },
  numeric: { to: 1700, from: [1700], serialize: (x: number) => String(x), parse: (x: string) => Number(x) },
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
    types,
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
    const password = createHmac("sha256", env.tokenEncKey).update("agent_reader").digest("hex");
    g._ro = connect(env.databaseUrl, 2, { user: ref ? `agent_reader.${ref}` : "agent_reader", password });
  }
  return g._ro;
}

export type Row = Record<string, unknown>;

/** Run an agent-supplied SELECT in a read-only sandbox (agent_reader role, agent.* views only). */
export async function readonlyQuery(query: string, maxRows = 500): Promise<{ rows: Row[]; truncated: boolean }> {
  const q = query.trim().replace(/;+\s*$/, "");
  if (!/^(select|with)\b/i.test(q)) throw new Error("Only a single SELECT (or WITH ... SELECT) statement is allowed.");
  if (q.includes(";")) throw new Error("Only a single statement is allowed.");
  const rows = await dbReader().begin("read only", async (tx) => {
    await tx`set local statement_timeout = '5s'`;
    await tx`set local search_path = agent`;
    return tx.unsafe(`select * from (${q}) as q limit ${maxRows + 1}`);
  });
  const list = rows as unknown as Row[];
  return { rows: list.slice(0, maxRows), truncated: list.length > maxRows };
}
