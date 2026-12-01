// query_sql sandbox for D1 (SQLite). Pure module: no database access, unit-testable offline.
//
// D1 has no roles, no read-only connections and its authorizer only blocks ATTACH/PRAGMA query_only (measured in
// the spike, work/cloudflare.md Q3), so the barrier is this validator. Layers:
//   1. validateSelect(): a tokenizer-based validator. One statement, SELECT/VALUES only (WITH lists are walked,
//      because "WITH x AS (...) DELETE ..." is legal SQLite), no comments, no DML/DDL/PRAGMA/ATTACH keywords at any
//      depth, no internal object names (fin_*, sqlite_*, _cf_*, d1_*, pragma_*), no memory-bomb functions, no
//      RECURSIVE, only known agent_* views. Fails closed on anything it does not tokenize.
//   2. The query runs wrapped in "select * from (<q>) as q limit N" (readonlyQuery in lib/db.ts).
//   3. Convention check (tests/db/sandbox-schema.test.ts, CI): AGENT_VIEWS equals the agent_* views in the migrations and
//      every table/view is either an agent_* view or prefixed fin_/sqlite_/_cf_/d1_ (so a future migration that adds
//      an unprefixed table cannot silently become queryable).
// Why it is sound: a single statement that begins with SELECT cannot modify a SQLite database (no data-modifying CTE
// inside a SELECT, no side-effecting core functions, load_extension is disabled), so the validator only has to
// guarantee "one statement, starting with SELECT, no internal object names".

export class SqlRejected extends Error {}

/** The query_sql surface. MUST match the agent_* views created by migrations/ (enforced by a test). */
export const AGENT_VIEWS = [
  "agent_accounts",
  "agent_balance_history",
  "agent_categories",
  "agent_data",
  "agent_holding_history",
  "agent_holdings",
  "agent_investment_transactions",
  "agent_meta",
  "agent_net_worth_daily",
  "agent_portfolio_value_daily",
  "agent_recurring",
  "agent_transactions",
] as const;
const VIEW_SET: ReadonlySet<string> = new Set(AGENT_VIEWS);

type Tok = { t: "word" | "qident" | "str" | "num" | "punct" | "param"; v: string };

export function tokenize(sql: string, allowParams: boolean): Tok[] {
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
    if (c === "$" && allowParams && /[1-9]/.test(sql[i + 1] ?? "")) {
      // Saved queries only: $1..$99. Everything else ($name, ?, ?1, :x, @x) stays banned.
      let j = i + 1;
      while (j < n && /[0-9]/.test(sql[j])) j++;
      if (j - i - 1 > 2 || (j < n && /[A-Za-z_]/.test(sql[j]))) throw new SqlRejected("Invalid parameter reference.");
      out.push({ t: "param", v: sql.slice(i + 1, j) }); i = j; continue;
    }
    if (c === "?" || c === ":" || c === "@" || c === "$") throw new SqlRejected("Bind parameters are not allowed here.");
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
// Only the agent_* views are public. Anything else that exists in the database is prefixed with one of these.
const FORBIDDEN_PREFIX = /^(fin_|sqlite|_cf_|d1_|pragma_|main$|temp$)/i;
const MAX_JOINS = 12;

export type Validated = {
  /** The SQL to run, with $N parameters rewritten to ?N. */
  sql: string;
  /** Highest parameter index referenced (0 if none): bind exactly this many values. */
  maxParam: number;
};

export function validateSelect(input: string, opts: { params?: boolean } = {}): Validated {
  const sql = input.trim().replace(/;+\s*$/, "");
  if (!sql) throw new SqlRejected("Empty query.");
  if (sql.length > 20_000) throw new SqlRejected("Query too long.");
  if (sql.includes("\0")) throw new SqlRejected("NUL byte.");
  const toks = tokenize(sql, !!opts.params);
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

  let joins = 0, maxParam = 0;
  let out = "";
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.t === "word") {
      const w = t.v.toLowerCase();
      if (FORBIDDEN_WORDS.has(w)) throw new SqlRejected(`Keyword not allowed: ${w}`);
      if (FORBIDDEN_PREFIX.test(w)) throw new SqlRejected(`Object not allowed: ${t.v}`);
      if (w.startsWith("agent_") && !VIEW_SET.has(w)) throw new SqlRejected(`Unknown view: ${t.v}`);
      if (w === "join") joins++;
      // A bare "replace" is only a function call: replace(
      if (w === "replace" && !(toks[i + 1]?.t === "punct" && toks[i + 1].v === "(")) throw new SqlRejected("Keyword not allowed: replace");
    } else if (t.t === "qident") {
      const w = t.v.toLowerCase();
      if (FORBIDDEN_WORDS.has(w) || FORBIDDEN_PREFIX.test(w)) throw new SqlRejected(`Object not allowed: ${t.v}`);
      if (w.startsWith("agent_") && !VIEW_SET.has(w)) throw new SqlRejected(`Unknown view: ${t.v}`);
    } else if (t.t === "param") {
      maxParam = Math.max(maxParam, Number(t.v));
    }
  }
  if (joins > MAX_JOINS) throw new SqlRejected(`Too many joins (max ${MAX_JOINS}).`);

  if (maxParam > 0) {
    // Rewrite $N -> ?N with a second, token-aware pass over the original text (strings/idents keep their text).
    out = rewriteParams(sql);
  } else out = sql;
  return { sql: out, maxParam };
}

/** Replace $N outside string/identifier literals with ?N. The text was already tokenized successfully. */
function rewriteParams(sql: string): string {
  let out = "";
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i];
    if (c === "'" || c === '"' || c === "`" || c === "[") {
      const close = c === "[" ? "]" : c;
      let j = i + 1;
      for (;;) {
        if (sql[j] === close) { if (c !== "[" && sql[j + 1] === close) { j += 2; continue; } break; }
        j++;
      }
      out += sql.slice(i, j + 1); i = j + 1; continue;
    }
    if (c === "$" && /[1-9]/.test(sql[i + 1] ?? "")) { out += "?"; i++; continue; }
    out += c; i++;
  }
  return out;
}
