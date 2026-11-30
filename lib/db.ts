import postgres from "postgres";
import { env } from "./env";

// Supavisor transaction pooler: no prepared statements.
const g = globalThis as unknown as { _sql?: postgres.Sql; _sqlRo?: postgres.Sql };

export function db(): postgres.Sql {
  g._sql ??= postgres(env.databaseUrl, { prepare: false, max: 3, idle_timeout: 20, ssl: "require" });
  return g._sql;
}

export function dbReadonly(): postgres.Sql {
  g._sqlRo ??= postgres(env.databaseUrlReadonly, { prepare: false, max: 2, idle_timeout: 20, ssl: "require" });
  return g._sqlRo;
}
