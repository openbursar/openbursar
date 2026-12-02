// Action routes: what the Next.js server actions used to be. Mounted at /actions by src/web/app.tsx behind the owner
// gate and the same-origin check.
//   * JSON routes (called by islands): answer { ok: true, ... } or { error } with a 4xx/5xx status.
//   * Form routes (plain <form method="post">): do the work, then redirect back (303, post/redirect/get).
import { Hono } from "hono";
import { deleteCookie, setCookie } from "hono/cookie";
import { revokeGrant } from "@/lib/auth/grants";
import { removePasskey } from "@/lib/auth/store";
import { exec, first, sql } from "@/lib/db";
import { authEnv } from "@/lib/owner";
import { setSecret, setSetting, validTimezone } from "@/lib/settings";
import { setBenchmarkEnabled } from "@/lib/benchmark";
import { createConnection, disconnectConnection, recentRefresh, syncAll } from "@/lib/sync";
import { providerCtx, ProviderError } from "@/lib/providers";
import { createSandboxItem, plaidProvider } from "@/lib/providers/plaid";
import { demoProvider } from "@/lib/providers/demo";
import { listCategories } from "@/lib/categories";
import { applyRulesToAll, deleteRuleRow, insertRule, parseRule, setMerchantCategory, setRuleEnabledRow } from "@/lib/rules";
import { MAX_BATCH, setTransactionCategories, setTransactionsReviewed } from "@/lib/transactions";
import { deleteSavedQuery, getSavedQuery, runSavedQuery, saveQuery as storeQuery, validateQueryInput } from "@/lib/saved-queries";
import { UUID_RE } from "@/lib/http";
import { background, body, type C, type WebEnv } from "./ctx";

const msg = (e: unknown) => (e instanceof ProviderError ? e.hint ?? e.message : (e as Error).message);
const settle = () => new Promise((r) => setTimeout(r, 300)); // let a just-started sync mark its lease before the page reloads

export const actions = new Hono<WebEnv>();
const fail = (c: C, error: string) => c.json({ error }, 400);

actions.post("/refresh", async (c) => {
  if (await recentRefresh()) return fail(c, "A sync ran in the last 5 minutes.");
  background(c, () => syncAll("refresh"));
  await settle();
  return c.json({ ok: true });
});

actions.post("/connections/:id/sync", async (c) => {
  const id = c.req.param("id");
  if (!UUID_RE.test(id)) return fail(c, "invalid id");
  background(c, () => syncAll("refresh", { connectionId: id }));
  await settle();
  return c.json({ ok: true });
});

actions.post("/connections/:id/remove", async (c) => {
  const id = c.req.param("id");
  if (!UUID_RE.test(id)) return fail(c, "invalid id");
  const { keepHistory } = await body<{ keepHistory?: boolean }>(c);
  const r = await disconnectConnection(id, { keepHistory: !!keepHistory });
  if (r.provider_error) return fail(c, `Removed here, but the provider reported: ${r.provider_error}`);
  return c.json({ ok: true });
});

actions.post("/accounts/:id/hidden", async (c) => {
  const id = c.req.param("id");
  if (!UUID_RE.test(id)) return fail(c, "invalid id");
  const { hidden } = await body<{ hidden?: boolean }>(c);
  await exec(sql`update fin_accounts set hidden = ${!!hidden} where id = ${id}`);
  return c.json({ ok: true });
});

actions.post("/plaid-keys", async (c) => {
  const form = await body<Record<string, unknown>>(c);
  const parsed = plaidProvider.configSchema!.safeParse({
    clientId: String(form.clientId ?? "").trim(),
    secret: String(form.secret ?? "").trim(),
    env: form.env === "production" ? "production" : "sandbox",
  });
  if (!parsed.success) return fail(c, parsed.error.issues[0]?.message ?? "Check the fields.");
  try {
    await plaidProvider.validateConfig!(parsed.data);
  } catch (e) {
    return fail(c, msg(e));
  }
  await setSecret("provider:plaid", parsed.data);
  return c.json({ ok: true });
});

actions.post("/demo", async (c) => {
  const existing = await first(sql`select 1 as x from fin_connections where provider = 'demo' and status <> 'disconnected' limit 1`);
  if (existing) return fail(c, "Demo data is already connected.");
  const ctx = await providerCtx(demoProvider);
  const id = await createConnection("demo", await demoProvider.complete(ctx, {}));
  await syncAll("connect", { connectionId: id }); // demo is fast; do it inline so the page has data
  return c.json({ ok: true });
});

actions.post("/sandbox-bank", async (c) => {
  try {
    const ctx = await providerCtx(plaidProvider);
    const { publicToken } = await createSandboxItem(ctx);
    const connected = await plaidProvider.complete(ctx, { public_token: publicToken, institution: { name: "First Platypus Bank (test)" } });
    const id = await createConnection("plaid", connected);
    background(c, () => syncAll("connect", { connectionId: id }));
  } catch (e) {
    return fail(c, msg(e));
  }
  await settle();
  return c.json({ ok: true });
});

/** Form post from Settings -> Preferences. Invalid values are ignored, as before. */
actions.post("/prefs", async (c) => {
  const form = await c.req.parseBody();
  const tz = String(form.timezone ?? "");
  const cur = String(form.base_currency ?? "").toUpperCase();
  if (validTimezone(tz)) await setSetting("timezone", tz);
  if (/^[A-Z]{3}$/.test(cur)) await setSetting("base_currency", cur);
  return c.redirect("/settings#deployment", 303);
});

/** Form post from Settings -> Privacy & data. */
actions.post("/benchmark", async (c) => {
  const form = await c.req.parseBody();
  if (form.on === "1") await setBenchmarkEnabled(true);
  else if (form.on === "0") await setBenchmarkEnabled(false);
  return c.redirect("/settings#privacy", 303);
});

actions.post("/theme", async (c) => {
  const { theme } = await body<{ theme?: string }>(c);
  if (theme === "light" || theme === "dark") setCookie(c, "theme", theme, { path: "/", maxAge: 31536000, sameSite: "Lax" });
  else deleteCookie(c, "theme", { path: "/" });
  return c.json({ ok: true });
});

// ---- categorization rules ----
const num = (v: unknown) => {
  const s = String(v ?? "").trim().replace(/,/g, "");
  return s === "" ? undefined : Number(s);
};

actions.post("/rules", async (c) => {
  const f = await body<Record<string, unknown>>(c);
  try {
    const t = String(f.transfer ?? "");
    const r = parseRule({
      name: String(f.name ?? ""),
      match: {
        merchant_contains: String(f.merchant ?? ""), description_contains: String(f.description ?? ""),
        amount_min: num(f.amount_min), amount_max: num(f.amount_max),
      },
      action: { category: String(f.category ?? "") || undefined, is_transfer: t === "yes" ? true : t === "no" ? false : undefined },
    }, await listCategories());
    await insertRule(r);
    await applyRulesToAll();
  } catch (e) {
    return fail(c, (e as Error).message);
  }
  return c.json({ ok: true });
});

/** Re-run every enabled rule over all transactions. Answers how many transactions changed. */
actions.post("/rules/reapply", async (c) => {
  try {
    return c.json({ ok: true, changed: await applyRulesToAll() });
  } catch (e) {
    return fail(c, (e as Error).message);
  }
});

actions.post("/rules/:id/enabled", async (c) => {
  const { enabled } = await body<{ enabled?: boolean }>(c);
  await setRuleEnabledRow(c.req.param("id"), !!enabled);
  await applyRulesToAll();
  return c.json({ ok: true });
});

actions.post("/rules/:id/delete", async (c) => {
  await deleteRuleRow(c.req.param("id"));
  await applyRulesToAll();
  return c.json({ ok: true });
});

actions.post("/merchant-category", async (c) => {
  const f = await body<{ merchant?: unknown; category?: unknown }>(c);
  try {
    if (typeof f.merchant !== "string") return fail(c, "Merchant name must be text.");
    let categoryKey: string | null;
    if (f.category === null || f.category === undefined || f.category === "") {
      categoryKey = null;
    } else if (typeof f.category === "string") {
      categoryKey = f.category;
    } else {
      return fail(c, "Invalid category key.");
    }
    const result = await setMerchantCategory(f.merchant, categoryKey);
    return c.json({ ok: true, ...result });
  } catch (e) {
    return fail(c, (e as Error).message);
  }
});

// ---- transaction review & categorization (K1) ----
const isDbError = (e: unknown): boolean => {
  const m = e instanceof Error ? e.message : String(e ?? "");
  return /sqlite|d1[_:]|constraint|no such |syntax error|database/i.test(m);
};

actions.post("/transactions/category", async (c) => {
  const f = await body<{ items?: unknown }>(c);
  if (!Array.isArray(f.items) || f.items.length < 1 || f.items.length > MAX_BATCH) {
    return fail(c, `Expected 1 to ${MAX_BATCH} transactions.`);
  }
  const items: { id: string; key: string | null }[] = [];
  for (const rawItem of f.items) {
    if (typeof rawItem !== "object" || rawItem === null || Array.isArray(rawItem)) {
      return fail(c, "Each item must be an object with id and key.");
    }
    const item = rawItem as { id?: unknown; key?: unknown };
    if (typeof item.id !== "string") return fail(c, "Invalid transaction id.");
    const id = item.id.trim();
    if (!id || id.length > 64) return fail(c, "Invalid transaction id.");
    if (item.key !== null && (typeof item.key !== "string" || !item.key)) {
      return fail(c, "Invalid category key.");
    }
    items.push({ id, key: item.key });
  }
  try {
    const result = await setTransactionCategories(items);
    return c.json({ ok: true, ...result });
  } catch (e) {
    if (isDbError(e)) return c.json({ error: "Could not update transaction category." }, 500);
    return fail(c, (e as Error).message);
  }
});

actions.post("/transactions/reviewed", async (c) => {
  const f = await body<{ ids?: unknown; reviewed?: unknown }>(c);
  if (!Array.isArray(f.ids) || f.ids.length < 1 || f.ids.length > MAX_BATCH) {
    return fail(c, `Expected 1 to ${MAX_BATCH} transaction ids.`);
  }
  if (typeof f.reviewed !== "boolean") return fail(c, "Reviewed must be true or false.");
  const ids: string[] = [];
  for (const rawId of f.ids) {
    if (typeof rawId !== "string") return fail(c, "Invalid transaction id.");
    const id = rawId.trim();
    if (!id || id.length > 64) return fail(c, "Invalid transaction id.");
    ids.push(id);
  }
  try {
    const result = await setTransactionsReviewed(ids, f.reviewed);
    return c.json({ ok: true, ...result });
  } catch (e) {
    if (isDbError(e)) return c.json({ error: "Could not update review status." }, 500);
    return fail(c, (e as Error).message);
  }
});

// ---- saved queries ----
actions.post("/queries", async (c) => {
  const f = await body<Record<string, unknown>>(c);
  try {
    const id = String(f.id ?? "");
    const count = Math.min(Number(f.pcount ?? 0) || 0, 8);
    const params = Array.from({ length: count }, (_, i) => ({
      name: String(f[`p${i}_name`] ?? ""), type: String(f[`p${i}_type`] ?? "text"),
      default: String(f[`p${i}_default`] ?? ""), required: f[`p${i}_required`] === "on",
      description: String(f[`p${i}_description`] ?? ""),
    })).filter((p) => p.name.trim() !== "");
    const q = await validateQueryInput({
      slug: String(f.slug ?? ""), title: String(f.title ?? ""), description: String(f.description ?? ""),
      sql: String(f.sql ?? ""), params, expose_as_tool: f.expose_as_tool === "on", show_on_dashboard: f.show_on_dashboard === "on",
    });
    await storeQuery(id || null, q);
  } catch (e) {
    return fail(c, (e as Error).message);
  }
  return c.json({ ok: true });
});

actions.post("/queries/:id/delete", async (c) => {
  await deleteSavedQuery(c.req.param("id"));
  return c.json({ ok: true });
});

/** Run a saved query once with its defaults and return the first rows (or the error). */
actions.post("/queries/:id/test", async (c) => {
  const q = await getSavedQuery(c.req.param("id"));
  if (!q) return c.json({ error: "Query not found." });
  try {
    const r = await runSavedQuery(q, {}, { maxRows: 20, sample: true });
    return c.json({ rows: r.rows, truncated: r.truncated });
  } catch (e) {
    return c.json({ error: (e as Error).message }); // shown in the result panel, not as a failed request
  }
});

// ---- security and AI access ----
actions.post("/passkeys/:id/remove", async (c) => {
  const ok = await removePasskey(authEnv().DB, c.req.param("id"));
  if (!ok) return fail(c, "You can't remove your only passkey. Add another one first.");
  return c.json({ ok: true });
});

actions.post("/grants/:id/revoke", async (c) => {
  try {
    await revokeGrant(authEnv(), c.req.param("id"));
  } catch (e) {
    return fail(c, (e as Error).message);
  }
  return c.json({ ok: true });
});
