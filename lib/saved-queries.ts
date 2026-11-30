// Saved queries (extension tier 1): named, parameterized, read-only SQL over agent_* that serves as an
// MCP tool (q_<slug>) and a dashboard card. Execution goes only through the validator in lib/sql-sandbox.ts
// (via readonlyQuery in lib/db.ts); parameters are written $1..$n and bound as real parameters, never interpolated.
import { all, exec, first, json, readonlyQuery, sql, type BindParam, type Row } from "./db";
import { localDate, prefs } from "./settings";

export type ParamType = "text" | "number" | "date";
export type QueryParam = { name: string; type: ParamType; required: boolean; default: string | number | null; description?: string };
export type SavedQuery = {
  id: string; slug: string; title: string; description: string; sql: string; params: QueryParam[];
  expose_as_tool: boolean; show_on_dashboard: boolean; created_at: string;
};
export type QueryInput = Pick<SavedQuery, "slug" | "title" | "description" | "sql" | "params" | "expose_as_tool" | "show_on_dashboard">;

export const MAX_PARAMS = 8;
export const SLUG_RE = /^[a-z0-9_]+$/;
const NAME_RE = /^[a-z][a-z0-9_]*$/;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

const validDate = (s: string) => ISO.test(s) && !Number.isNaN(Date.parse(s + "T00:00:00Z")) && new Date(s + "T00:00:00Z").toISOString().slice(0, 10) === s;

type SavedQueryRow = Omit<SavedQuery, "params" | "expose_as_tool" | "show_on_dashboard"> & { params: string; expose_as_tool: number; show_on_dashboard: number };
const fromRow = (r: SavedQueryRow): SavedQuery => ({
  ...r, params: JSON.parse(r.params) as QueryParam[], expose_as_tool: !!r.expose_as_tool, show_on_dashboard: !!r.show_on_dashboard,
});

export async function listSavedQueries(): Promise<SavedQuery[]> {
  return (await all<SavedQueryRow>(sql`select * from fin_saved_queries order by created_at, slug`)).map(fromRow);
}
export async function getSavedQuery(id: string): Promise<SavedQuery | undefined> {
  const r = await first<SavedQueryRow>(sql`select * from fin_saved_queries where id = ${id}`);
  return r ? fromRow(r) : undefined;
}

/** Insert or update (by id) a validated query definition. Throws a readable message on a duplicate slug. */
export async function saveQuery(id: string | null, q: QueryInput): Promise<string> {
  const rid = id ?? crypto.randomUUID();
  try {
    await exec(sql`
      insert into fin_saved_queries (id, slug, title, description, sql, params, expose_as_tool, show_on_dashboard)
      values (${rid}, ${q.slug}, ${q.title}, ${q.description}, ${q.sql}, ${json(q.params)}, ${q.expose_as_tool}, ${q.show_on_dashboard})
      on conflict (id) do update set slug = excluded.slug, title = excluded.title, description = excluded.description,
        sql = excluded.sql, params = excluded.params, expose_as_tool = excluded.expose_as_tool, show_on_dashboard = excluded.show_on_dashboard`);
  } catch (e) {
    if (/UNIQUE/i.test((e as Error).message)) throw new Error(`A query with the slug "${q.slug}" already exists.`);
    throw e;
  }
  return rid;
}

export async function deleteSavedQuery(id: string) {
  await exec(sql`delete from fin_saved_queries where id = ${id}`);
}

/** Date defaults: an ISO date or a relative token resolved in the household timezone. */
function resolveDateDefault(token: string, tz: string): string | null {
  if (validDate(token)) return token;
  const today = localDate(tz);
  if (token === "today") return today;
  if (token === "month_start") return today.slice(0, 8) + "01";
  if (token === "year_start") return today.slice(0, 5) + "01-01";
  const m = /^today-(\d{1,5})d$/.exec(token);
  return m ? localDate(tz, -Number(m[1])) : null;
}
const isDateDefault = (token: string) => validDate(token) || ["today", "month_start", "year_start"].includes(token) || /^today-\d{1,5}d$/.test(token);

/** Validate and normalize the params definition from the UI / DB. Throws with a readable message. */
export function normalizeParams(raw: unknown): QueryParam[] {
  if (!Array.isArray(raw)) throw new Error("params must be a list.");
  if (raw.length > MAX_PARAMS) throw new Error(`At most ${MAX_PARAMS} parameters.`);
  const seen = new Set<string>();
  return raw.map((p, i) => {
    const o = (p ?? {}) as Record<string, unknown>;
    const name = String(o.name ?? "").trim();
    if (!NAME_RE.test(name)) throw new Error(`Parameter ${i + 1}: name must be lowercase letters, digits and underscores (start with a letter).`);
    if (seen.has(name)) throw new Error(`Parameter name "${name}" is used twice.`);
    seen.add(name);
    const type = o.type;
    if (type !== "text" && type !== "number" && type !== "date") throw new Error(`Parameter ${name}: type must be text, number or date.`);
    let def: string | number | null = null;
    if (o.default !== undefined && o.default !== null && o.default !== "") {
      if (type === "number") {
        def = Number(o.default);
        if (!Number.isFinite(def)) throw new Error(`Parameter ${name}: default must be a number.`);
      } else if (type === "date") {
        def = String(o.default).trim();
        if (!isDateDefault(def)) throw new Error(`Parameter ${name}: default must be YYYY-MM-DD, today, today-30d, month_start or year_start.`);
      } else def = String(o.default).slice(0, 500);
    }
    const description = o.description ? String(o.description).slice(0, 300) : undefined;
    return { name, type, required: o.required === true && def === null, default: def, ...(description ? { description } : {}) };
  });
}

/** Coerce user/agent-supplied values into typed bind params, applying defaults. */
export async function bindParams(defs: QueryParam[], args: Record<string, unknown> = {}, opts: { sample?: boolean } = {}): Promise<BindParam[]> {
  const tz = defs.some((d) => d.type === "date") ? (await prefs()).timezone : "UTC";
  return defs.map((d) => {
    const given = args[d.name];
    let v: unknown = given === undefined || given === null || given === "" ? undefined : given;
    if (v === undefined && d.default !== null) v = d.type === "date" ? resolveDateDefault(String(d.default), tz) : d.default;
    if (v === undefined || v === null) {
      if (d.required && !opts.sample) throw new Error(`Missing required parameter "${d.name}".`);
      // Validation at save time uses a neutral sample so a required parameter doesn't block saving.
      const sample = d.type === "text" ? "" : d.type === "number" ? 0 : localDate(tz);
      return { type: d.type, value: d.required ? sample : null };
    }
    if (d.type === "number") {
      const n = typeof v === "number" ? v : Number(String(v));
      if (!Number.isFinite(n)) throw new Error(`Parameter "${d.name}" must be a number.`);
      return { type: "number", value: n };
    }
    if (d.type === "date") {
      const s = String(v);
      if (!validDate(s)) throw new Error(`Parameter "${d.name}" must be a date (YYYY-MM-DD).`);
      return { type: "date", value: s };
    }
    const s = String(v);
    if (s.length > 500) throw new Error(`Parameter "${d.name}" is too long (max 500 characters).`);
    return { type: "text", value: s };
  });
}

/** Run a saved query through the read-only sandbox. */
export async function runSavedQuery(q: Pick<SavedQuery, "sql" | "params">, args: Record<string, unknown> = {}, opts: { maxRows?: number; sample?: boolean } = {}) {
  const bound = await bindParams(q.params, args, { sample: opts.sample });
  return readonlyQuery(q.sql, opts.maxRows ?? 500, bound);
}

/** Validate a query definition and prove it runs (with its defaults) in the sandbox. Returns the normalized input. */
export async function validateQueryInput(input: {
  slug: string; title: string; description: string; sql: string; params: unknown; expose_as_tool: boolean; show_on_dashboard: boolean;
}): Promise<QueryInput> {
  const slug = input.slug.trim();
  if (!SLUG_RE.test(slug) || slug.length > 48) throw new Error("Slug may only contain lowercase letters, digits and underscores (max 48).");
  const title = input.title.trim();
  if (!title) throw new Error("Give the query a title.");
  const sql = input.sql.trim();
  if (!sql) throw new Error("SQL is empty.");
  if (sql.length > 10_000) throw new Error("SQL is too long (max 10,000 characters).");
  const params = normalizeParams(input.params);
  const refs = [...sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1]));
  if (refs.some((n) => n < 1 || n > params.length)) throw new Error(`The SQL uses $${Math.max(...refs)} but only ${params.length} parameter(s) are defined.`);
  try {
    await runSavedQuery({ sql, params }, {}, { maxRows: 5, sample: true });
  } catch (e) {
    throw new Error(`Query failed: ${(e as Error).message}`);
  }
  return { slug, title, description: input.description.trim(), sql, params, expose_as_tool: input.expose_as_tool, show_on_dashboard: input.show_on_dashboard };
}

export type { Row };
