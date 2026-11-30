// query_sql sandbox for D1 (SQLite). D1 has no roles, no authorizer and no read-only connections, so
// safety comes from layers (see work/cloudflare.md, Q3):
//   1. validateSelect(): a tokenizer-based validator. One statement, SELECT/VALUES only (CTE lists are
//      walked, because "WITH x AS (...) DELETE ..." is legal SQLite), no comments, no DML/DDL/PRAGMA/ATTACH
//      keywords at any depth, no internal object names (fin_*, sqlite_*, _cf_*, d1_*, pragma_*), no
//      memory-bomb functions. Only the agent_* views are meant to be queryable.
//   2. runReadonly(): executes inside db.batch([PRAGMA query_only=1, <query>, PRAGMA query_only=0]) when the
//      platform supports it (probed in the escape tests), wrapped in a row-limited subselect.
//   3. Convention check (tests/CI): every table in sqlite_master is prefixed fin_/sqlite_/_cf_/d1_.

export class SqlRejected extends Error {}

type Tok = { t: "word" | "qident" | "str" | "num" | "punct" | "param"; v: string };

export function tokenize(sql: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === "-" && sql[i + 1] === "-") throw new SqlRejected("Comments are not allowed.");
    if (c === "/" && sql[i + 1] === "*") throw new SqlRejected("Comments are not allowed.");
    if (c === "'") {
      let j = i + 1, s = "";
      for (;;) {
        if (j >= n) throw new SqlRejected("Unterminated string literal.");
        if (sql[j] === "'") { if (sql[j + 1] === "'") { s += "'"; j += 2; continue; } break; }
        s += sql[j++];
      }
      out.push({ t: "str", v: s }); i = j + 1; continue;
    }
    if (c === '"' || c === "`" || c === "[") {
      const close = c === "[" ? "]" : c;
      let j = i + 1, s = "";
      for (;;) {
        if (j >= n) throw new SqlRejected("Unterminated quoted identifier.");
        if (sql[j] === close) { if (c !== "[" && sql[j + 1] === close) { s += close; j += 2; continue; } break; }
        s += sql[j++];
      }
      out.push({ t: "qident", v: s }); i = j + 1; continue;
    }
    if (/[A-Za-z_\u0080-￿]/.test(c)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_$\u0080-￿]/.test(sql[j])) j++;
      out.push({ t: "word", v: sql.slice(i, j) }); i = j; continue;
    }
    if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(sql[i + 1] ?? ""))) {
      let j = i + 1;
      while (j < n && /[0-9A-Za-z_.]/.test(sql[j])) j++;
      out.push({ t: "num", v: sql.slice(i, j) }); i = j; continue;
    }
    if (c === "?" || c === ":" || c === "@" || c === "$") {
      // bind parameters (?, ?1, :name, @name, $name) are never allowed from the agent: it must inline literals.
      throw new SqlRejected("Bind parameters are not allowed.");
    }
    if (c === ";") throw new SqlRejected("Only a single statement is allowed.");
    if ("(),.*+-/%<>=!|&~^".includes(c)) { out.push({ t: "punct", v: c }); i++; continue; }
    throw new SqlRejected(`Unexpected character ${JSON.stringify(c)}.`);
  }
  return out;
}

const FORBIDDEN_WORDS = new Set([
  "insert", "update", "delete", "attach", "detach", "pragma", "vacuum", "reindex", "analyze", "create", "drop", "alter",
  "begin", "commit", "rollback", "savepoint", "release", "explain", "load_extension", "readfile", "writefile",
  "randomblob", "zeroblob", "recursive", "upsert", "returning", "virtual", "trigger", "temp", "temporary", "into",
  "match", // FTS / virtual-table shenanigans; not needed
]);
// Only the agent_* views are public. Anything else that exists in the DB is prefixed with one of these.
const FORBIDDEN_PREFIX = /^(fin_|sqlite_|_cf_|d1_|pragma_|main\b|temp\b|sqlite)/i;

export function validateSelect(input: string): string {
  let sql = input.trim().replace(/;+\s*$/, "");
  if (!sql) throw new SqlRejected("Empty query.");
  if (sql.length > 20_000) throw new SqlRejected("Query too long.");
  if (sql.includes("\0")) throw new SqlRejected("NUL byte.");
  const toks = tokenize(sql);
  const words = toks.map((t) => (t.t === "word" ? t.v.toLowerCase() : null));
  if (words[0] !== "select" && words[0] !== "with" && words[0] !== "values") throw new SqlRejected("Only SELECT (or WITH ... SELECT) is allowed.");

  // Balanced parentheses, so the row-limit wrapper "select * from (<q>) limit N" cannot be closed early.
  let bal = 0;
  for (const t of toks) {
    if (t.t === "punct" && t.v === "(") bal++;
    if (t.t === "punct" && t.v === ")" && --bal < 0) throw new SqlRejected("Unbalanced parentheses.");
  }
  if (bal !== 0) throw new SqlRejected("Unbalanced parentheses.");

  // Walk WITH lists: find the first top-level statement verb after the CTEs.
  if (words[0] === "with") {
    let depth = 0, verb: string | null = null;
    for (let i = 1; i < toks.length; i++) {
      const t = toks[i];
      if (t.t === "punct" && t.v === "(") depth++;
      else if (t.t === "punct" && t.v === ")") depth--;
      else if (depth === 0 && words[i] && ["select", "insert", "update", "delete", "replace", "values"].includes(words[i]!)) { verb = words[i]!; break; }
    }
    if (verb !== "select" && verb !== "values") throw new SqlRejected("WITH must be followed by SELECT.");
  }

  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.t === "word") {
      const w = t.v.toLowerCase();
      if (FORBIDDEN_WORDS.has(w)) throw new SqlRejected(`Keyword not allowed: ${w}`);
      if (FORBIDDEN_PREFIX.test(w)) throw new SqlRejected(`Object not allowed: ${t.v}`);
      // A bare "replace" is only a function call: replace(
      if (w === "replace" && !(toks[i + 1]?.t === "punct" && toks[i + 1].v === "(")) throw new SqlRejected("Keyword not allowed: replace");
    } else if (t.t === "qident") {
      const w = t.v.toLowerCase();
      if (FORBIDDEN_WORDS.has(w) || FORBIDDEN_PREFIX.test(w)) throw new SqlRejected(`Object not allowed: ${t.v}`);
    }
  }
  return sql;
}

export type Row = Record<string, unknown>;

/**
 * Validate, then run in a row-limited subselect. `readOnlyPragma` wraps the call in query_only when D1 supports it.
 */
export async function readonlyQuery(db: D1Database, query: string, maxRows = 500, opts: { pragma?: boolean } = {}): Promise<{ rows: Row[]; truncated: boolean }> {
  const q = validateSelect(query);
  const wrapped = `select * from (${q}) as q limit ${maxRows + 1}`;
  let results: D1Result<Row>;
  if (opts.pragma) {
    const r = await db.batch<Row>([db.prepare("pragma query_only = 1"), db.prepare(wrapped), db.prepare("pragma query_only = 0")]);
    results = r[1];
  } else {
    results = await db.prepare(wrapped).all<Row>();
  }
  const list = results.results ?? [];
  return { rows: list.slice(0, maxRows), truncated: list.length > maxRows };
}
