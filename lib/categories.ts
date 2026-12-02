// Canonical categories (Plaid personal-finance-category primaries) with fixed chart slots (ui-design §2).
export const CATEGORIES: Record<string, { label: string; slot: number | null }> = {
  FOOD_AND_DRINK: { label: "Food & drink", slot: 1 },
  GENERAL_MERCHANDISE: { label: "Shopping", slot: 2 },
  RENT_AND_UTILITIES: { label: "Rent & utilities", slot: 3 },
  TRANSPORTATION: { label: "Transportation", slot: 4 },
  ENTERTAINMENT: { label: "Entertainment", slot: 5 },
  TRAVEL: { label: "Travel", slot: 6 },
  MEDICAL: { label: "Medical", slot: 7 },
  LOAN_PAYMENTS: { label: "Loan payments", slot: 8 },
  PERSONAL_CARE: { label: "Personal care", slot: 0 },
  GENERAL_SERVICES: { label: "Services", slot: 0 },
  HOME_IMPROVEMENT: { label: "Home improvement", slot: 0 },
  GOVERNMENT_AND_NON_PROFIT: { label: "Government & non-profit", slot: 0 },
  BANK_FEES: { label: "Bank fees", slot: 0 },
  INCOME: { label: "Income", slot: null },
  TRANSFER_IN: { label: "Transfer in", slot: null },
  TRANSFER_OUT: { label: "Transfer out", slot: null },
  UNCATEGORIZED: { label: "Uncategorized", slot: 0 },
};

export function categoryLabel(key: string | null | undefined) {
  if (!key) return "Uncategorized";
  return CATEGORIES[key]?.label ?? key.toLowerCase().replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
}

/** CSS color for the category dot; null slot = hollow ring (income/transfers). */
export function categoryColor(key: string | null | undefined): string | null {
  const slot = key ? CATEGORIES[key]?.slot : 0;
  if (slot === null) return null;
  return slot && slot > 0 ? `var(--chart-${slot})` : "var(--chart-other)";
}

// ---------- owner-defined categories (K1) ----------
// The 17 built-ins above are seeded into fin_categories by migrations/0011_categories.sql (builtin = 1); the owner can
// add up to MAX_CUSTOM_CATEGORIES more. fin_categories is not queryable through query_sql; agents see agent_categories.
// Written only from the owner session (never through MCP).
//
// Ordering: `position` groups kinds, spend first, then income, then transfer. A new category (or one whose kind
// changes) is placed LAST within its kind's group (so a custom spend category sits after "Uncategorized"; the owner can
// move it with reorderCategories). reorderCategories must keep the kinds grouped in that order.
import { all, batch, first, sql, type Sql } from "./db";
import { applyRulesAllSql, MERCHANT_OVERRIDE_ONLY } from "./rules";

export type CategoryKind = "spend" | "income" | "transfer";
export type Category = { key: string; label: string; kind: CategoryKind; slot: number | null; builtin: boolean; position: number };

export const MAX_CUSTOM_CATEGORIES = 50;
const KINDS: readonly CategoryKind[] = ["spend", "income", "transfer"];
const KEY_RE = /^[A-Z][A-Z0-9_]{0,39}$/;

type CategoryRow = { key: string; label: string; kind: CategoryKind; slot: number | null; builtin: number; position: number };
const toCategory = (r: CategoryRow): Category => ({ key: r.key, label: r.label, kind: r.kind, slot: r.slot, builtin: !!r.builtin, position: r.position });

/** All categories ordered by position (kinds grouped spend, income, transfer), then key. */
export async function listCategories(): Promise<Category[]> {
  return (await all<CategoryRow>(sql`select key, label, kind, slot, builtin, position from fin_categories order by position, key`)).map(toCategory);
}

/** Label and colour lookups over a list from listCategories(); same output rules as categoryLabel / categoryColor. */
export function categoryLookup(cats: readonly Category[]) {
  const byKey = new Map(cats.map((c) => [c.key, c]));
  return {
    label(key: string | null | undefined): string {
      if (!key) return "Uncategorized";
      return byKey.get(key)?.label ?? key.toLowerCase().replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
    },
    color(key: string | null | undefined): string | null {
      const slot = key ? byKey.get(key)?.slot : 0;
      if (slot === null) return null;
      return slot && slot > 0 ? `var(--chart-${slot})` : "var(--chart-other)";
    },
  };
}

function cleanLabel(raw: unknown): string {
  if (typeof raw !== "string") throw new Error("A category needs a name.");
  const label = raw.trim().normalize("NFC");
  if (label.length < 1 || label.length > 40) throw new Error("A category name must be 1 to 40 characters.");
  // Controls, format characters (bidi/zero-width/soft hyphen/tags), line/paragraph separators, private-use, unassigned,
  // and explicit invisible fillers/variation selectors that could disguise a label in agent_categories.
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cn}\u034f\u115f\u1160\u3164\uffa0\ufe00-\ufe0f\u{e0100}-\u{e01ef}]/u.test(label)) {
    throw new Error("A category name cannot contain control characters.");
  }
  return label;
}

/** Key from a label: uppercase, runs of anything but A-Z0-9 become "_", trimmed; "C_" prefix if it starts with a digit. */
export function categoryKeyFromLabel(label: string): string {
  let key = label.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  if (!key) throw new Error("That name has no letters or digits to build a category key from.");
  if (/^[0-9]/.test(key)) key = `C_${key}`;
  key = key.slice(0, 40).replace(/_+$/, "");
  if (!KEY_RE.test(key)) throw new Error("Could not build a valid category key from that name.");
  return key;
}

function assertKind(kind: unknown): asserts kind is CategoryKind {
  if (!KINDS.includes(kind as CategoryKind)) throw new Error("Kind must be spend, income or transfer.");
}

function assertSlot(slot: unknown): asserts slot is number {
  if (typeof slot !== "number" || !Number.isInteger(slot) || slot < 0 || slot > 8) throw new Error("Colour slot must be a whole number from 0 to 8.");
}

/** Income and transfer categories are always hollow (slot null); spend categories take a slot 0..8 (0 = "other"). */
function slotFor(kind: CategoryKind, slot: number | null | undefined, fallback: number): number | null {
  if (kind !== "spend") {
    if (slot !== undefined && slot !== null) throw new Error("Income and transfer categories have no colour slot.");
    return null;
  }
  if (slot === undefined) return fallback;
  if (slot === null) throw new Error("A spend category needs a colour slot (0 to 8).");
  assertSlot(slot);
  return slot;
}

function assertLabelFree(cats: readonly Category[], label: string, exceptKey?: string) {
  const lower = label.toLowerCase();
  if (cats.some((c) => c.key !== exceptKey && c.label.toLowerCase() === lower)) throw new Error(`A category named "${label}" already exists.`);
}

/** Statements that open a slot at the end of `kind`'s group (every later position moves up by one). */
const shiftAfter = (kind: CategoryKind): Sql =>
  sql`update fin_categories set position = position + 1 where position > (select coalesce(max(position), 0) from fin_categories where kind = ${kind})`;
const endOf = (kind: CategoryKind): Sql => sql`(select coalesce(max(position), 0) + 1 from fin_categories where kind = ${kind})`;

export async function createCategory(input: { label: string; kind?: CategoryKind; slot?: number | null }): Promise<Category> {
  const label = cleanLabel(input.label);
  const kind = input.kind ?? "spend";
  assertKind(kind);
  const slot = slotFor(kind, input.slot, 0);
  const cats = await listCategories();
  assertLabelFree(cats, label);
  const key = categoryKeyFromLabel(label);
  if (cats.some((c) => c.key === key)) throw new Error(`The key ${key} (from "${label}") is already used by another category.`);
  // The cap is enforced by the statements themselves (no read-then-write race): both the shift and the insert are
  // conditional on fewer than MAX_CUSTOM_CATEGORIES custom rows, and 0 rows inserted means the cap was reached.
  const underCap = sql`(select count(*) from fin_categories where builtin = 0) < ${MAX_CUSTOM_CATEGORIES}`;
  const res = await batch([
    sql`${shiftAfter(kind)} and ${underCap}`,
    sql`insert into fin_categories (key, label, kind, slot, position, builtin)
      select ${key}, ${label}, ${kind}, ${slot}, ${endOf(kind)}, 0 where ${underCap}`,
  ]);
  if (Number(res[1]?.meta?.changes ?? 0) === 0) throw new Error(`At most ${MAX_CUSTOM_CATEGORIES} custom categories.`);
  return (await getCategory(key))!;
}

async function getCategory(key: string): Promise<Category | undefined> {
  const r = await first<CategoryRow>(sql`select key, label, kind, slot, builtin, position from fin_categories where key = ${key}`);
  return r ? toCategory(r) : undefined;
}

/** Custom categories only; built-ins keep their names and colours. Changing kind moves it to the end of the new group. */
export async function updateCategory(key: string, patch: { label?: string; kind?: CategoryKind; slot?: number | null }): Promise<Category> {
  const cat = await getCategory(key);
  if (!cat) throw new Error("Unknown category.");
  if (cat.builtin) throw new Error("Built-in categories cannot be changed.");
  const label = patch.label === undefined ? cat.label : cleanLabel(patch.label);
  const kind = patch.kind ?? cat.kind;
  assertKind(kind);
  // Moving back to spend resets to the "other" colour unless the same patch gives a slot; income/transfer force null.
  const slot = slotFor(kind, patch.slot, cat.kind === "spend" ? (cat.slot ?? 0) : 0);
  if (label !== cat.label) assertLabelFree(await listCategories(), label, key);
  const stmts: Sql[] = [];
  if (kind !== cat.kind) stmts.push(shiftAfter(kind));
  stmts.push(sql`update fin_categories set label = ${label}, kind = ${kind}, slot = ${slot},
    position = ${kind !== cat.kind ? endOf(kind) : sql`position`}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') where key = ${key} and builtin = 0`);
  await batch(stmts);
  return (await getCategory(key))!;
}

/** `keys` must list every category exactly once, with kinds grouped spend, income, transfer. */
export async function reorderCategories(keys: string[]): Promise<void> {
  // Accepted for a single-owner app: `cats` is read outside the write transaction, so a category created or deleted by
  // a concurrent tab can make this list stale. The write then leaves some positions equal and ordering falls back to key.
  const cats = await listCategories();
  if (!Array.isArray(keys) || keys.length !== cats.length || new Set(keys).size !== keys.length) throw new Error("Reorder needs every category exactly once.");
  const byKey = new Map(cats.map((c) => [c.key, c]));
  let last = -1;
  for (const k of keys) {
    const c = byKey.get(k);
    if (!c) throw new Error(`Unknown category: ${String(k).slice(0, 60)}`);
    const rank = KINDS.indexOf(c.kind);
    if (rank < last) throw new Error("Categories must stay grouped: spend, then income, then transfer.");
    last = rank;
  }
  await batch([sql`update fin_categories set position = o.key + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
    from json_each(${JSON.stringify(keys)}) o where o.value = fin_categories.key and fin_categories.position <> o.key + 1`]);
}

/**
 * The statements deleteCategory runs as ONE batch (exported so a test can run them after the target has vanished).
 * With a `to`, the first statement deliberately violates fin_categories' key and label checks when `to` no longer
 * exists, which fails the whole batch; the reassigning updates are also guarded by the same existence test. The last
 * statement re-applies every rule to every transaction, reading the already-rewritten fin_rules inside the transaction.
 * `txIndex` / `ruleIndexes` say which result entries hold the transaction and rule change counts.
 */
export function deleteCategoryStatements(key: string, to: string | null): { stmts: Sql[]; txIndex: number; ruleIndexes: number[] } {
  const stmts: Sql[] = [];
  const ruleIndexes: number[] = [];
  const targetExists = sql`exists (select 1 from fin_categories where key = ${to})`;
  if (to !== null) {
    stmts.push(sql`insert into fin_categories (key, label, kind, slot, position, builtin)
      select 'k1_guard', '', 'spend', 0, 0, 0 where not ${targetExists}`);
  }
  const txIndex = stmts.length;
  stmts.push(to !== null
    ? sql`update fin_transactions set category_user = ${to} where category_user = ${key} and ${targetExists}`
    : sql`update fin_transactions set category_user = null where category_user = ${key}`);
  ruleIndexes.push(stmts.length);
  if (to !== null) {
    stmts.push(sql`update fin_rules set action = case
      when ${MERCHANT_OVERRIDE_ONLY} and (select kind from fin_categories where key = ${to}) = 'transfer'
        then json_remove(json_set(action, '$.category', ${to}), '$.is_transfer')
      when ${MERCHANT_OVERRIDE_ONLY} and (select kind from fin_categories where key = ${to}) in ('spend', 'income')
        then json_set(action, '$.category', ${to}, '$.is_transfer', json('false'))
      else json_set(action, '$.category', ${to})
    end where json_extract(action, '$.category') = ${key} and ${targetExists}`);
  } else {
    stmts.push(sql`delete from fin_rules where json_extract(action, '$.category') = ${key} and (json_extract(action, '$.is_transfer') is null or ${MERCHANT_OVERRIDE_ONLY})`);
    ruleIndexes.push(stmts.length);
    stmts.push(sql`update fin_rules set action = json_remove(action, '$.category') where json_extract(action, '$.category') = ${key}`);
  }
  stmts.push(sql`delete from fin_categories where key = ${key} and builtin = 0`);
  stmts.push(applyRulesAllSql());
  return { stmts, txIndex, ruleIndexes };
}

/**
 * Delete a custom category. In ONE batch (one transaction): manual choices (category_user) and rules pointing at it move
 * to `reassignTo`, or, without it, manual choices are cleared and the category is removed from rules (a rule left with
 * no action is deleted). Then rules are re-applied, in the same batch. Returns how many transactions and rules changed.
 * The pre-reads below are not transactional with the batch (accepted for a single-owner app); the existence of
 * `reassignTo` is re-checked inside the batch.
 */
export async function deleteCategory(key: string, opts: { reassignTo?: string | null } = {}): Promise<{ transactions: number; rules: number }> {
  const cat = await getCategory(key);
  if (!cat) throw new Error("Unknown category.");
  if (cat.builtin) throw new Error("Built-in categories cannot be deleted.");
  const to = opts.reassignTo ?? null;
  if (to !== null) {
    if (to === key) throw new Error("Pick a different category to move things to.");
    if (!(await getCategory(to))) throw new Error("The category to move things to does not exist.");
  }
  const { stmts, txIndex, ruleIndexes } = deleteCategoryStatements(key, to);
  const res = await batch(stmts);
  const changes = (i: number) => Number(res[i]?.meta?.changes ?? 0);
  return { transactions: changes(txIndex), rules: ruleIndexes.reduce((n, i) => n + changes(i), 0) };
}
