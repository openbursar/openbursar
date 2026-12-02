// Categorization rules (extension tier 1). Matching and application are set-based SQL generated here (the plpgsql
// fin.rule_matches / fin.apply_rules of the Postgres version do not port): the enabled rules travel as ONE JSON
// parameter and are expanded with json_each, so a statement never nears D1's 100-bound-parameter limit.
//
// Precedence (documented in DESIGN.md):
//   category:    category_user > category_rule (first matching enabled rule by priority) > category_provider
//   is_transfer: rule (is_transfer_rule, when a matching rule sets it) > provider flag. The provider's value is
//                never overwritten, so disabling or deleting a rule restores it.
import { all, batch, exec, first, json, raw, sql, type Sql } from "./db";
import { CATEGORIES } from "./categories";

export type RuleMatch = {
  merchant_exact?: string; merchant_contains?: string; description_contains?: string; amount_min?: number; amount_max?: number;
  account_id?: string; provider_category?: string;
};
export type RuleAction = { category?: string; is_transfer?: boolean };
export type Rule = { id: string; name: string; enabled: boolean; priority: number; match: RuleMatch; action: RuleAction; created_at: string; matches: number };
export type MerchantCategoryOverride = { id: string; merchant: string; category: string; is_transfer: boolean | null; matches: number };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONTROL_CHAR_RE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cn}\p{Cs}\u034f\u115f\u1160\u3164\uffa0\ufe00-\ufe0f\u{e0100}-\u{e01ef}]/u;

function validateMerchantExact(raw: unknown): string {
  if (typeof raw !== "string") throw new Error("Merchant name must be text.");
  const trimmed = raw.trim();
  if (trimmed.length < 1 || trimmed.length > 200) throw new Error("Merchant name must be 1 to 200 characters.");
  if (CONTROL_CHAR_RE.test(trimmed)) throw new Error("Merchant name cannot contain control characters.");
  return trimmed;
}

/**
 * Validate user input into a clean match/action pair. Throws a readable error. Pure: `categories` is the set of keys an
 * action may assign (every category from listCategories(), custom ones included); it is REQUIRED so a caller cannot
 * silently validate against a stale built-in list.
 * provider_category conditions stay built-in only, because providers only ever emit built-in keys.
 */
export function parseRule(input: { name?: string; match: RuleMatch; action: RuleAction; priority?: number }, categories: readonly { key: string; label: string }[]) {
  const labels = new Map(categories.map((c) => [c.key, c.label]));
  const name = (input.name ?? "").trim();
  const m = input.match;
  const match: RuleMatch = {};
  if (m.merchant_exact !== undefined) {
    if (typeof m.merchant_exact !== "string") throw new Error("Merchant name must be text.");
    if (m.merchant_exact.trim()) match.merchant_exact = validateMerchantExact(m.merchant_exact);
  }
  if (m.merchant_contains?.trim()) match.merchant_contains = m.merchant_contains.trim().slice(0, 200);
  if (m.description_contains?.trim()) match.description_contains = m.description_contains.trim().slice(0, 200);
  for (const k of ["amount_min", "amount_max"] as const) {
    const v = m[k];
    if (v != null) {
      if (typeof v !== "number" || !Number.isFinite(v)) throw new Error("Amounts must be numbers.");
      match[k] = v;
    }
  }
  if (match.amount_min != null && match.amount_max != null && match.amount_min > match.amount_max) throw new Error("Amount min is above max.");
  if (m.account_id) {
    if (!UUID.test(m.account_id)) throw new Error("Invalid account.");
    match.account_id = m.account_id.toLowerCase();
  }
  if (m.provider_category) {
    if (!(m.provider_category in CATEGORIES)) throw new Error("Unknown provider category.");
    match.provider_category = m.provider_category;
  }
  if (!Object.keys(match).length) throw new Error("Add at least one condition (merchant, description, amount, account or provider category).");

  const action: RuleAction = {};
  if (input.action.category) {
    if (!labels.has(input.action.category)) throw new Error("Pick a category from the list.");
    action.category = input.action.category;
  }
  if (typeof input.action.is_transfer === "boolean") action.is_transfer = input.action.is_transfer;
  if (!Object.keys(action).length) throw new Error("Choose what the rule does (set a category and/or mark as transfer).");

  const label = match.merchant_exact ?? match.merchant_contains ?? match.description_contains ?? "rule";
  return { name: name || `${label} → ${action.category ? labels.get(action.category) : action.is_transfer ? "transfer" : "not a transfer"}`.slice(0, 120), match, action, priority: input.priority ?? 100 };
}

type RuleRow = { id: string; name: string; enabled: number; priority: number; match: string; action: string; created_at: string };

// ---------- persistence ----------

export async function insertRule(r: ReturnType<typeof parseRule>) {
  await exec(sql`insert into fin_rules (id, name, match, action, priority) values (${crypto.randomUUID()}, ${r.name}, ${json(r.match)}, ${json(r.action)}, ${r.priority})`);
}
export async function setRuleEnabledRow(id: string, enabled: boolean) {
  await exec(sql`update fin_rules set enabled = ${enabled} where id = ${id}`);
}
export async function deleteRuleRow(id: string) {
  await exec(sql`delete from fin_rules where id = ${id}`);
}

// ---------- matching and application (SQL) ----------

/**
 * SQL boolean: does the rule in json_each row `r` match transaction alias `t`? The rule JSON is
 * {"m": {...match, amounts in CENTS}, "c": category|null, "x": 0|1|null}. An empty match matches nothing.
 */
const matchSql = (r: string, t: string) => raw(`(
  (length(trim(coalesce(json_extract(${r}.value,'$.m.merchant_exact'), ''))) > 0
   or json_extract(${r}.value,'$.m.merchant_contains') is not null or json_extract(${r}.value,'$.m.description_contains') is not null
   or json_extract(${r}.value,'$.m.amount_min') is not null or json_extract(${r}.value,'$.m.amount_max') is not null
   or json_extract(${r}.value,'$.m.account_id') is not null or json_extract(${r}.value,'$.m.provider_category') is not null)
  and (json_extract(${r}.value,'$.m.merchant_exact') is null
       or lower(trim(coalesce(nullif(trim(${t}.merchant), ''), ${t}.description, ''))) = lower(trim(json_extract(${r}.value,'$.m.merchant_exact'))))
  and (json_extract(${r}.value,'$.m.merchant_contains') is null
       or instr(lower(coalesce(nullif(trim(${t}.merchant), ''), ${t}.description, '')), lower(json_extract(${r}.value,'$.m.merchant_contains'))) > 0)
  and (json_extract(${r}.value,'$.m.description_contains') is null
       or instr(lower(coalesce(${t}.description, '')), lower(json_extract(${r}.value,'$.m.description_contains'))) > 0)
  and (json_extract(${r}.value,'$.m.amount_min') is null or ${t}.amount_cents >= json_extract(${r}.value,'$.m.amount_min'))
  and (json_extract(${r}.value,'$.m.amount_max') is null or ${t}.amount_cents <= json_extract(${r}.value,'$.m.amount_max'))
  and (json_extract(${r}.value,'$.m.account_id') is null or ${t}.account_id = lower(json_extract(${r}.value,'$.m.account_id')))
  and (json_extract(${r}.value,'$.m.provider_category') is null
       or upper(coalesce(${t}.category_provider, '')) = upper(json_extract(${r}.value,'$.m.provider_category')))
)`);

const cents = (n: unknown) => (typeof n === "number" ? Math.round(n * 100) : null);
const ruleMatchJson = (r: RuleRow) => {
  const m = JSON.parse(r.match) as RuleMatch;
  return { ...m, amount_min: cents(m.amount_min), amount_max: cents(m.amount_max) };
};

/** Enabled rules in precedence order (priority, created_at, id) as the JSON array that applyRulesSql expands. */
export async function compiledRules(): Promise<string> {
  const rows = await all<RuleRow>(sql`select * from fin_rules where enabled = 1 order by priority, created_at, id`);
  return JSON.stringify(rows.map((r) => {
    const a = JSON.parse(r.action) as RuleAction;
    return {
      m: ruleMatchJson(r),
      c: typeof a.category === "string" && a.category !== "" ? a.category : null,
      x: typeof a.is_transfer === "boolean" ? (a.is_transfer ? 1 : 0) : null,
    };
  }));
}

/**
 * One set-based statement that recomputes category_rule / is_transfer_rule for the transactions selected by `scope`
 * (a predicate over fin_transactions alias t). Never touches category_user. Only rows whose value changes are
 * written, so the statement's change count is the number of transactions that changed.
 */
export function applyRulesSql(rulesJson: string, scope: Sql): Sql {
  return applyRulesFrom(sql`select key, value from json_each(${rulesJson})`, scope);
}

/**
 * The same recompute over the WHOLE table, but with the enabled rules read from fin_rules inside the statement itself
 * (same ordering and the same {m, c, x} shape as compiledRules). Lets a caller append it to a batch so a rule rewrite
 * and the recompute commit or roll back together. Amounts are converted to cents like JS Math.round(n * 100).
 */
export function applyRulesAllSql(): Sql {
  const cents = (k: string) => `(case when json_type(match,'$.${k}') in ('integer','real') then (cast(json_extract(match,'$.${k}') * 100 + 0.5 as integer)
      - (json_extract(match,'$.${k}') * 100 + 0.5 < cast(json_extract(match,'$.${k}') * 100 + 0.5 as integer))) end)`;
  return applyRulesFrom(sql`select row_number() over (order by priority, created_at, id) as key,
      json_object('m', json_set(match, '$.amount_min', ${raw(cents("amount_min"))}, '$.amount_max', ${raw(cents("amount_max"))}),
        'c', case when json_type(action,'$.category') = 'text' and json_extract(action,'$.category') <> '' then json_extract(action,'$.category') end,
        'x', case json_type(action,'$.is_transfer') when 'true' then 1 when 'false' then 0 end) as value
    from fin_rules where enabled = 1`, sql`true`);
}

function applyRulesFrom(rulesSource: Sql, scope: Sql): Sql {
  return sql`
    with rules as (${rulesSource}),
    calc as (
      select t.id,
        (select json_extract(r.value,'$.c') from rules r
          where json_extract(r.value,'$.c') is not null and ${matchSql("r", "t")} order by r.key limit 1) as cat,
        (select json_extract(r.value,'$.x') from rules r
          where json_extract(r.value,'$.x') is not null and ${matchSql("r", "t")} order by r.key limit 1) as xfer
      from fin_transactions t where ${scope}
    )
    update fin_transactions set category_rule = calc.cat, is_transfer_rule = calc.xfer
    from calc
    where calc.id = fin_transactions.id
      and (fin_transactions.category_rule is not calc.cat or fin_transactions.is_transfer_rule is not calc.xfer)`;
}

async function countRuleMatches(r: RuleRow): Promise<number> {
  const one = JSON.stringify([{ m: ruleMatchJson(r) }]);
  const n = await first<{ n: number }>(sql`select count(*) as n from fin_transactions t, json_each(${one}) r where ${matchSql("r", "t")}`);
  return Number(n?.n ?? 0);
}

/** Rules with the number of transactions each one's conditions match (independent of precedence). */
export async function listRules(): Promise<Rule[]> {
  const rows = await all<RuleRow>(sql`select * from fin_rules order by priority, created_at, id`);
  const out: Rule[] = [];
  for (const r of rows) {
    out.push({
      id: r.id, name: r.name, enabled: !!r.enabled, priority: r.priority, match: JSON.parse(r.match) as RuleMatch,
      action: JSON.parse(r.action) as RuleAction, created_at: r.created_at, matches: await countRuleMatches(r),
    });
  }
  return out;
}

/** Recompute rule-driven category / transfer flag for all transactions. Returns the number of rows changed. */
export async function applyRulesToAll(): Promise<number> {
  return exec(applyRulesSql(await compiledRules(), sql`true`));
}

// ---------- owner-only merchant-level category overrides ----------

export const MERCHANT_OVERRIDE_ONLY = sql`json_type(match, '$.merchant_exact') = 'text' and (select count(*) from json_each(match)) = 1`;
const merchantOverrideWhere = (merchant: string) =>
  sql`${MERCHANT_OVERRIDE_ONLY} and lower(trim(json_extract(match, '$.merchant_exact'))) = lower(${merchant})`;

/**
 * Set (or with `categoryKey === null`, clear) an owner-defined exact-merchant category rule in `fin_rules`,
 * and recompute `fin_transactions` atomically inside a single `batch()`.
 * Spend and income categories automatically set `is_transfer: false` so mis-tagged provider transfers count as
 * spending/income; transfer categories leave `is_transfer` untouched. Clearing the rule restores provider values.
 */
export async function setMerchantCategory(
  merchant: string,
  categoryKey: string | null,
): Promise<{ ruleId: string | null; transactions: number }> {
  const trimmed = validateMerchantExact(merchant);

  if (categoryKey === null) {
    const res = await batch([
      sql`delete from fin_rules where ${merchantOverrideWhere(trimmed)}`,
      applyRulesAllSql(),
    ]);
    return { ruleId: null, transactions: Number(res[1]?.meta?.changes ?? 0) };
  }

  if (typeof categoryKey !== "string" || categoryKey.length === 0) throw new Error("Invalid category key.");
  const cat = await first<{ key: string; label: string; kind: string }>(
    sql`select key, label, kind from fin_categories where key = ${categoryKey}`,
  );
  if (!cat) throw new Error(`Unknown category: ${categoryKey.slice(0, 60)}`);

  const match: RuleMatch = { merchant_exact: trimmed };
  const action: RuleAction = {
    category: cat.key,
    ...(cat.kind === "spend" || cat.kind === "income" ? { is_transfer: false } : {}),
  };
  const name = `${trimmed} → ${cat.label}`.slice(0, 120);

  const existing = await all<{ id: string }>(
    sql`select id from fin_rules where ${merchantOverrideWhere(trimmed)} order by priority, created_at, id`,
  );
  const ruleId = existing[0]?.id ?? crypto.randomUUID();
  const stmts: Sql[] = [
    // Re-check inside the batch so a concurrent deleteCategory cannot leave a rule referencing a missing category.
    sql`insert into fin_categories (key, label, kind, slot, position, builtin)
      select 'k1_guard', '', 'spend', 0, 0, 0
      where not exists (select 1 from fin_categories where key = ${cat.key})`,
    existing.length > 0
      ? sql`update fin_rules set name = ${name}, match = ${json(match)}, action = ${json(action)}, enabled = 1, priority = 10 where id = ${ruleId}`
      : sql`insert into fin_rules (id, name, enabled, priority, match, action) values (${ruleId}, ${name}, 1, 10, ${json(match)}, ${json(action)})`,
  ];
  if (existing.length > 1) {
    stmts.push(sql`delete from fin_rules where ${merchantOverrideWhere(trimmed)} and id <> ${ruleId}`);
  }
  stmts.push(applyRulesAllSql());

  const res = await batch(stmts);
  return { ruleId, transactions: Number(res[res.length - 1]?.meta?.changes ?? 0) };
}

/** Active exact-merchant category override rules with match counts. */
export async function listMerchantCategoryOverrides(): Promise<MerchantCategoryOverride[]> {
  const rows = await all<RuleRow>(
    sql`select * from fin_rules where enabled = 1 and ${MERCHANT_OVERRIDE_ONLY} and json_type(action, '$.category') = 'text' order by priority, created_at, id`,
  );
  const out: MerchantCategoryOverride[] = [];
  for (const r of rows) {
    const m = JSON.parse(r.match) as RuleMatch;
    const a = JSON.parse(r.action) as RuleAction;
    if (!m.merchant_exact || !a.category) continue;
    out.push({
      id: r.id,
      merchant: m.merchant_exact,
      category: a.category,
      is_transfer: typeof a.is_transfer === "boolean" ? a.is_transfer : null,
      matches: await countRuleMatches(r),
    });
  }
  return out;
}
