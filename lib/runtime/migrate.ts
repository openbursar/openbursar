// Applies migrations/*.sql in filename order against any SqlDb, tracking applied files in the same table wrangler
// uses for D1 (`d1_migrations`: id, name, applied_at), so a database can move between Cloudflare and other targets.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { SqlDb } from "./types";

/** Split a migration file into statements (comments stripped; none of ours has ';' inside a string). */
export function splitStatements(text: string): string[] {
  return text.replace(/--.*$/gm, "").split(/;\s*(?:\n|$)/).map((s) => s.trim()).filter(Boolean);
}

export async function migrate(db: SqlDb, dir = "migrations"): Promise<string[]> {
  await db.prepare(
    "CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)",
  ).run();
  const done = new Set((await db.prepare("select name from d1_migrations").all<{ name: string }>()).results.map((r) => r.name));
  const applied: string[] = [];
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    if (done.has(f)) continue;
    const stmts = splitStatements(readFileSync(join(dir, f), "utf8")).map((s) => db.prepare(s));
    // One transaction per file, including the bookkeeping row: a failure leaves the file unapplied.
    await db.batch([...stmts, db.prepare("insert into d1_migrations (name) values (?1)").bind(f)]);
    applied.push(f);
  }
  return applied;
}
