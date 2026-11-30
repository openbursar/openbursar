"use server";
// Server actions. Every one re-checks the owner session.
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { exec, first, sql } from "@/lib/db";
import { getOwner } from "@/lib/owner";
import { runInBackground } from "@/lib/background";
import { setSecret, setSetting } from "@/lib/settings";
import { createConnection, disconnectConnection, recentRefresh, syncAll } from "@/lib/sync";
import { providerCtx, ProviderError } from "@/lib/providers";
import { createSandboxItem, plaidProvider } from "@/lib/providers/plaid";
import { demoProvider } from "@/lib/providers/demo";
import { applyRulesToAll, deleteRuleRow, insertRule, parseRule, setRuleEnabledRow } from "@/lib/rules";
import { deleteSavedQuery, getSavedQuery, runSavedQuery, saveQuery as storeQuery, validateQueryInput } from "@/lib/saved-queries";

type Result = { error?: string } | void;

async function owner() {
  const o = await getOwner();
  if (!o) throw new Error("Not signed in");
  return o;
}
const msg = (e: unknown) => (e instanceof ProviderError ? e.hint ?? e.message : (e as Error).message);

export async function refreshAll(): Promise<Result> {
  await owner();
  if (await recentRefresh()) return { error: "A sync ran in the last 5 minutes." };
  runInBackground(() => syncAll("refresh"));
  await new Promise((r) => setTimeout(r, 300));
  revalidatePath("/", "layout");
}

export async function syncConnectionNow(id: string): Promise<Result> {
  await owner();
  runInBackground(() => syncAll("refresh", { connectionId: id }));
  await new Promise((r) => setTimeout(r, 300));
  revalidatePath("/", "layout");
}

export async function removeConnection(id: string, keepHistory: boolean): Promise<Result> {
  await owner();
  const r = await disconnectConnection(id, { keepHistory });
  revalidatePath("/", "layout");
  if (r.provider_error) return { error: `Removed here, but the provider reported: ${r.provider_error}` };
}

export async function toggleAccountHidden(accountId: string, hidden: boolean): Promise<Result> {
  await owner();
  await exec(sql`update fin_accounts set hidden = ${hidden} where id = ${accountId}`);
  revalidatePath("/", "layout");
}

export async function savePlaidKeys(_prev: unknown, form: FormData): Promise<{ error?: string; ok?: boolean }> {
  await owner();
  const parsed = plaidProvider.configSchema!.safeParse({
    clientId: String(form.get("clientId") ?? "").trim(),
    secret: String(form.get("secret") ?? "").trim(),
    env: form.get("env") === "production" ? "production" : "sandbox",
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the fields." };
  try {
    await plaidProvider.validateConfig!(parsed.data);
  } catch (e) {
    return { error: msg(e) };
  }
  await setSecret("provider:plaid", parsed.data);
  revalidatePath("/", "layout");
  return { ok: true };
}

export async function addDemo(): Promise<Result> {
  await owner();
  const existing = await first(sql`select 1 as x from fin_connections where provider = 'demo' and status <> 'disconnected' limit 1`);
  if (existing) return { error: "Demo data is already connected." };
  const ctx = await providerCtx(demoProvider);
  const id = await createConnection("demo", await demoProvider.complete(ctx, {}));
  await syncAll("connect", { connectionId: id }); // demo is fast; do it inline so the page has data
  revalidatePath("/", "layout");
}

export async function addSandboxBank(): Promise<Result> {
  await owner();
  try {
    const ctx = await providerCtx(plaidProvider);
    const { publicToken } = await createSandboxItem(ctx);
    const connected = await plaidProvider.complete(ctx, { public_token: publicToken, institution: { name: "First Platypus Bank (test)" } });
    const id = await createConnection("plaid", connected);
    runInBackground(() => syncAll("connect", { connectionId: id }));
  } catch (e) {
    return { error: msg(e) };
  }
  await new Promise((r) => setTimeout(r, 300));
  revalidatePath("/", "layout");
}

export async function savePrefs(form: FormData): Promise<void> {
  await owner();
  const tz = String(form.get("timezone") ?? "");
  const cur = String(form.get("base_currency") ?? "").toUpperCase();
  try { new Intl.DateTimeFormat("en", { timeZone: tz }); await setSetting("timezone", tz); } catch { /* ignore invalid */ }
  if (/^[A-Z]{3}$/.test(cur)) await setSetting("base_currency", cur);
  revalidatePath("/", "layout");
}

export async function setTheme(theme: string): Promise<void> {
  const store = await cookies();
  if (theme === "light" || theme === "dark") store.set("theme", theme, { path: "/", maxAge: 31536000, sameSite: "lax" });
  else store.delete("theme");
  revalidatePath("/", "layout");
}

// ---- categorization rules (extension tier 1) ----
const num = (v: FormDataEntryValue | null) => {
  const s = String(v ?? "").trim().replace(/,/g, "");
  return s === "" ? undefined : Number(s);
};

export async function addRule(_prev: unknown, form: FormData): Promise<{ error?: string; ok?: boolean }> {
  await owner();
  try {
    const t = String(form.get("transfer") ?? "");
    const r = parseRule({
      name: String(form.get("name") ?? ""),
      match: {
        merchant_contains: String(form.get("merchant") ?? ""), description_contains: String(form.get("description") ?? ""),
        amount_min: num(form.get("amount_min")), amount_max: num(form.get("amount_max")),
      },
      action: { category: String(form.get("category") ?? "") || undefined, is_transfer: t === "yes" ? true : t === "no" ? false : undefined },
    });
    await insertRule(r);
    await applyRulesToAll();
  } catch (e) {
    return { error: (e as Error).message };
  }
  revalidatePath("/", "layout");
  return { ok: true };
}

export async function setRuleEnabled(id: string, enabled: boolean): Promise<Result> {
  await owner();
  await setRuleEnabledRow(id, enabled);
  await applyRulesToAll();
  revalidatePath("/", "layout");
}

export async function deleteRule(id: string): Promise<Result> {
  await owner();
  await deleteRuleRow(id);
  await applyRulesToAll();
  revalidatePath("/", "layout");
}

/** Re-run every enabled rule over all transactions. Returns how many transactions changed. */
export async function reapplyRules(): Promise<{ error?: string; changed?: number }> {
  await owner();
  try {
    const changed = await applyRulesToAll();
    revalidatePath("/", "layout");
    return { changed };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

// ---- saved queries (extension tier 1) ----
export async function saveQuery(_prev: unknown, form: FormData): Promise<{ error?: string; ok?: boolean }> {
  await owner();
  try {
    const id = String(form.get("id") ?? "");
    const count = Math.min(Number(form.get("pcount") ?? 0) || 0, 8);
    const params = Array.from({ length: count }, (_, i) => ({
      name: String(form.get(`p${i}_name`) ?? ""), type: String(form.get(`p${i}_type`) ?? "text"),
      default: String(form.get(`p${i}_default`) ?? ""), required: form.get(`p${i}_required`) === "on",
      description: String(form.get(`p${i}_description`) ?? ""),
    })).filter((p) => p.name.trim() !== "");
    const q = await validateQueryInput({
      slug: String(form.get("slug") ?? ""), title: String(form.get("title") ?? ""), description: String(form.get("description") ?? ""),
      sql: String(form.get("sql") ?? ""), params, expose_as_tool: form.get("expose_as_tool") === "on", show_on_dashboard: form.get("show_on_dashboard") === "on",
    });
    await storeQuery(id || null, q);
  } catch (e) {
    return { error: (e as Error).message };
  }
  revalidatePath("/", "layout");
  return { ok: true };
}

export async function deleteQuery(id: string): Promise<Result> {
  await owner();
  await deleteSavedQuery(id);
  revalidatePath("/", "layout");
}

/** Run a saved query once with its defaults and return the first rows (or the error). */
export async function testQuery(id: string): Promise<{ error?: string; rows?: Record<string, unknown>[]; truncated?: boolean }> {
  await owner();
  const q = await getSavedQuery(id);
  if (!q) return { error: "Query not found." };
  try {
    const r = await runSavedQuery(q, {}, { maxRows: 20, sample: true });
    return { rows: r.rows, truncated: r.truncated };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

/** PLACEHOLDER until the passkey session lands: clears the session cookie the auth port sets. */
export async function signOut(): Promise<void> {
  (await cookies()).delete("__Host-ob_session");
  redirect("/login");
}
