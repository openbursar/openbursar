// Categorization rules (extension tier 1). Matching and application are set-based SQL (fin.rule_matches /
// fin.apply_rules in migration 0004); this module is the typed wrapper.
//
// Precedence (documented in DESIGN.md):
//   category:    category_user > category_rule (first matching enabled rule by priority) > category_provider
//   is_transfer: rule (is_transfer_rule, when a matching rule sets it) > provider flag. The provider's value is
//                never overwritten, so disabling or deleting a rule restores it.
import { db } from "./db";
import { CATEGORIES } from "./categories";

export type RuleMatch = {
  merchant_contains?: string; description_contains?: string; amount_min?: number; amount_max?: number;
  account_id?: string; provider_category?: string;
};
export type RuleAction = { category?: string; is_transfer?: boolean };
export type Rule = { id: string; name: string; enabled: boolean; priority: number; match: RuleMatch; action: RuleAction; created_at: Date; matches: number };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Validate user input into a clean match/action pair. Throws a readable error. */
export function parseRule(input: { name?: string; match: RuleMatch; action: RuleAction; priority?: number }) {
  const name = (input.name ?? "").trim();
  const m = input.match;
  const match: RuleMatch = {};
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
    if (!(input.action.category in CATEGORIES)) throw new Error("Pick a category from the list.");
    action.category = input.action.category;
  }
  if (typeof input.action.is_transfer === "boolean") action.is_transfer = input.action.is_transfer;
  if (!Object.keys(action).length) throw new Error("Choose what the rule does (set a category and/or mark as transfer).");

  const label = match.merchant_contains ?? match.description_contains ?? "rule";
  return { name: name || `${label} → ${action.category ? CATEGORIES[action.category].label : action.is_transfer ? "transfer" : "not a transfer"}`.slice(0, 120), match, action, priority: input.priority ?? 100 };
}

/** Rules with the number of transactions each one's conditions match (independent of precedence). */
export async function listRules(): Promise<Rule[]> {
  const rows = await db()`
    select r.id, r.name, r.enabled, r.priority, r.match, r.action, r.created_at,
           (select count(*)::int from fin.transactions t where fin.rule_matches(r.match, t)) as matches
    from fin.rules r order by r.priority, r.created_at, r.id`;
  return rows as unknown as Rule[];
}

/** Recompute rule-driven category / transfer flag for all transactions. Returns the number of rows changed. */
export async function applyRulesToAll(): Promise<number> {
  const [r] = await db()`select fin.apply_rules(null) as n`;
  return Number(r.n);
}
