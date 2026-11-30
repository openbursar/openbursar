// Minimal migration runner: applies supabase/migrations/*.sql in order, once each.
// Runs during `npm run build` (Vercel). Skips quietly when no database URL is configured.
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { createHmac } from "node:crypto";
import postgres from "postgres";

const url = process.env.POSTGRES_URL_NON_POOLING || process.env.POSTGRES_URL;
if (!url) {
  console.log("[migrate] No POSTGRES_URL set; skipping migrations.");
  process.exit(0);
}

function connect(u) {
  const parsed = new URL(u);
  for (const p of ["supa", "sslmode", "pgbouncer"]) parsed.searchParams.delete(p);
  return postgres(parsed.toString(), { ssl: process.env.PGSSL === "disable" ? false : "require", max: 1, prepare: false, onnotice: () => {} });
}

const sql = connect(url);
try {
  await sql`create schema if not exists fin`;
  await sql`create table if not exists fin.schema_migrations (name text primary key, applied_at timestamptz not null default now())`;
  const applied = new Set((await sql`select name from fin.schema_migrations`).map((r) => r.name));
  const dir = path.join(process.cwd(), "supabase", "migrations");
  const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
  for (const f of files) {
    if (applied.has(f)) continue;
    const body = await readFile(path.join(dir, f), "utf8");
    console.log(`[migrate] applying ${f}`);
    await sql.begin(async (tx) => {
      await tx.unsafe(body).simple();
      await tx`insert into fin.schema_migrations (name) values (${f})`;
    });
  }
  console.log("[migrate] up to date");
  // Password for the query_sql sandbox role, derived from TOKEN_ENC_KEY (see lib/db.ts).
  if (process.env.TOKEN_ENC_KEY) {
    const pw = createHmac("sha256", process.env.TOKEN_ENC_KEY).update("agent_reader").digest("hex");
    await sql.unsafe(`alter role agent_reader password '${pw}'`);
  } else {
    console.log("[migrate] TOKEN_ENC_KEY not set; query_sql will be unavailable until it is.");
  }
} finally {
  await sql.end();
}
