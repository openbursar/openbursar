"use server";
// Server actions. Every one re-checks the owner session.
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { getOwner, supabaseServer } from "@/lib/supabase/server";
import { setSecret, setSetting } from "@/lib/settings";
import { createConnection, disconnectConnection, syncAll } from "@/lib/sync";
import { providerCtx, ProviderError } from "@/lib/providers";
import { createSandboxItem, plaidProvider } from "@/lib/providers/plaid";
import { demoProvider } from "@/lib/providers/demo";
import { applyRulesToAll, parseRule } from "@/lib/rules";
import { getSavedQuery, runSavedQuery, validateQueryInput } from "@/lib/saved-queries";

type Result = { error?: string } | void;

async function owner() {
  const o = await getOwner();
  if (!o) throw new Error("Not signed in");
  return o;
}
const msg = (e: unknown) => (e instanceof ProviderError ? e.hint ?? e.message : (e as Error).message);

export async function refreshAll(): Promise<Result> {
  await owner();
  const [recent] = await db()`select 1 from fin.sync_runs where kind = 'refresh' and started_at > now() - interval '5 minutes' limit 1`;
  if (recent) return { error: "A sync ran in the last 5 minutes." };
  after(() => syncAll("refresh"));
  await new Promise((r) => setTimeout(r, 300));
  revalidatePath("/", "layout");
}

export async function syncConnectionNow(id: string): Promise<Result> {
  await owner();
  after(() => syncAll("refresh", { connectionId: id }));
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
  await db()`update fin.accounts set hidden = ${hidden} where id = ${accountId}`;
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
  const [existing] = await db()`select 1 from fin.connections where provider = 'demo' and status <> 'disconnected' limit 1`;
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
    after(() => syncAll("connect", { connectionId: id }));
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

export async function revokeClient(clientId: string): Promise<Result> {
  await owner();
  const sb = await supabaseServer();
  const { error } = await sb.auth.oauth.revokeGrant({ clientId });
  if (error) return { error: error.message };
  revalidatePath("/settings");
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
    const sql = db();
    await sql`insert into fin.rules (name, match, action, priority) values (${r.name}, ${sql.json(r.match as never)}, ${sql.json(r.action as never)}, ${r.priority})`;
    await applyRulesToAll();
  } catch (e) {
    return { error: (e as Error).message };
  }
  revalidatePath("/", "layout");
  return { ok: true };
}

export async function setRuleEnabled(id: string, enabled: boolean): Promise<Result> {
  await owner();
  await db()`update fin.rules set enabled = ${enabled} where id = ${id}`;
  await applyRulesToAll();
  revalidatePath("/", "layout");
}

export async function deleteRule(id: string): Promise<Result> {
  await owner();
  await db()`delete from fin.rules where id = ${id}`;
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
    const sql = db();
    if (id) {
      await sql`update fin.saved_queries set slug = ${q.slug}, title = ${q.title}, description = ${q.description}, sql = ${q.sql},
        params = ${sql.json(q.params as never)}, expose_as_tool = ${q.expose_as_tool}, show_on_dashboard = ${q.show_on_dashboard} where id = ${id}`;
    } else {
      await sql`insert into fin.saved_queries (slug, title, description, sql, params, expose_as_tool, show_on_dashboard)
        values (${q.slug}, ${q.title}, ${q.description}, ${q.sql}, ${sql.json(q.params as never)}, ${q.expose_as_tool}, ${q.show_on_dashboard})`;
    }
  } catch (e) {
    const err = e as Error & { code?: string };
    return { error: err.code === "23505" ? "That slug is already used by another query." : err.message };
  }
  revalidatePath("/", "layout");
  return { ok: true };
}

export async function deleteQuery(id: string): Promise<Result> {
  await owner();
  await db()`delete from fin.saved_queries where id = ${id}`;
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

export async function signOut(): Promise<void> {
  const sb = await supabaseServer();
  await sb.auth.signOut();
  redirect("/login");
}

// ---- login (email link or 6-digit code) ----
export async function sendLogin(_prev: unknown, form: FormData): Promise<{ sent?: string; error?: string }> {
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { error: "Enter a valid email address." };
  const next = String(form.get("next") ?? "/");
  // Only owner emails get a message, but the response is identical either way (no enumeration).
  if (env.ownerEmails.includes(email)) {
    const sb = await supabaseServer();
    const { error } = await sb.auth.signInWithOtp({
      email, options: { shouldCreateUser: true, emailRedirectTo: `${env.baseUrl}/auth/callback?next=${encodeURIComponent(safeNext(next))}` },
    });
    if (error && !/rate/i.test(error.message)) return { error: error.message };
    if (error) return { error: "Too many emails sent. Wait a minute and try again." };
  }
  return { sent: email };
}

export async function verifyCode(_prev: unknown, form: FormData): Promise<{ error?: string }> {
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const token = String(form.get("code") ?? "").replace(/\s/g, "");
  const sb = await supabaseServer();
  const { error } = await sb.auth.verifyOtp({ email, token, type: "email" });
  if (error) return { error: "That code didn't work. Check it or request a new one." };
  redirect(safeNext(String(form.get("next") ?? "/")));
}

function safeNext(n: string) {
  return n.startsWith("/") && !n.startsWith("//") ? n : "/";
}
