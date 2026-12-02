// JSON API routes (same paths and behaviour as the Next.js route handlers they replace).
//   owner-only (passkey session): /api/connect/*, /api/connections/*, /api/csv/*
//   self-authenticating (no session): /api/webhooks/:provider (provider signature), /api/cron/connection (bearer token)
import { Hono } from "hono";
import { ZodError } from "zod";
import { listGrants } from "@/lib/auth/grants";
import { decrypt, safeEqual } from "@/lib/crypto";
import { exec, first, sql } from "@/lib/db";
import { jsonError, UUID_RE } from "@/lib/http";
import { authEnv } from "@/lib/owner";
import { getProvider, providerCtx, ProviderError } from "@/lib/providers";
import { createConnection, cronToken, disconnectConnection, syncAll } from "@/lib/sync";
import { CsvError, MAX_BYTES } from "@/lib/csv/parse";
import { readUpload } from "@/lib/csv/file";
import { previewCsv, runImport } from "@/lib/csv/import";
import { background, body, type WebEnv } from "./ctx";

// ---------- owner-only ----------
export const ownerApi = new Hono<WebEnv>();

/** List active OAuth grants for connected AI assistants. */
ownerApi.get("/connect/grants", async (c) => {
  c.header("Cache-Control", "no-store");
  return c.json({ grants: await listGrants(authEnv()) });
});

/** Start connecting (widget providers return a token, e.g. a Plaid Link token).
 *  body: { connection_id?: uuid (repair an existing connection), options?: {...} } */
ownerApi.post("/connect/:provider/begin", async (c) => {
  const provider = c.req.param("provider");
  const p = getProvider(provider);
  if (!p.begin) return jsonError(`${p.name} doesn't need a connect step`);
  const b = await body<{ connection_id?: string; options?: Record<string, unknown> }>(c);
  let connection;
  if (b.connection_id) {
    if (!UUID_RE.test(b.connection_id)) return jsonError("invalid connection_id");
    const row = await first<{ external_id: string; secret_enc: string | null; cursor: string | null }>(sql`select external_id, secret_enc, cursor from fin_connections where id = ${b.connection_id} and provider = ${provider}`);
    if (!row) return jsonError("connection not found", 404);
    connection = { externalId: String(row.external_id), secret: row.secret_enc ? decrypt(String(row.secret_enc)) : null, cursor: row.cursor ? JSON.parse(row.cursor) : null };
  }
  return c.json(await p.begin(await providerCtx(p), { connection, options: b.options }));
});

/** Finish connecting. body: provider payload (e.g. { public_token, institution }), or
 *  { connection_id } when a repair (update mode) finished. Starts the first sync in the background. */
ownerApi.post("/connect/:provider/complete", async (c) => {
  const p = getProvider(c.req.param("provider"));
  const b = await body(c);
  if (typeof b.connection_id === "string") {
    const connectionId = b.connection_id;
    if (!UUID_RE.test(connectionId)) return jsonError("invalid connection_id");
    await exec(sql`update fin_connections set status = 'ok', error = null where id = ${connectionId}`);
    background(c, () => syncAll("connect", { connectionId }));
    return c.json({ ok: true, connection_id: connectionId });
  }
  const connected = await p.complete(await providerCtx(p), b);
  const id = await createConnection(p.id, connected);
  background(c, () => syncAll("connect", { connectionId: id }));
  return c.json({ ok: true, connection_id: id, institution: connected.institution ?? null });
});

/** Where a `redirect` provider sends the browser back after the user approved at the provider. The query string is the
 *  payload of complete(). Always answers with a redirect to Settings (the outcome is in the query string). */
ownerApi.get("/connect/:provider/callback", async (c) => {
  const back = (q: string) => c.redirect(`/settings?${q}#sources`, 303);
  try {
    const p = getProvider(c.req.param("provider"));
    if (p.connect.kind !== "redirect") return back("connect_error=" + encodeURIComponent(`${p.name} doesn't use a redirect connect.`));
    const connected = await p.complete(await providerCtx(p), c.req.query());
    const id = await createConnection(p.id, connected);
    background(c, () => syncAll("connect", { connectionId: id }));
    return back("connected=1");
  } catch (e) {
    const msg = e instanceof ProviderError ? (e.hint ?? e.message) : "Couldn't finish connecting. Try again.";
    if (!(e instanceof ProviderError)) console.error("connect callback failed:", e);
    return back("connect_error=" + encodeURIComponent(msg.replace(/[\u0000-\u001f\u007f]+/g, " ").slice(0, 300)));
  }
});

/** Sync one connection now. */
ownerApi.post("/connections/:id", async (c) => {
  const id = c.req.param("id");
  if (!UUID_RE.test(id)) return jsonError("invalid id");
  background(c, () => syncAll("refresh", { connectionId: id }));
  return c.json({ ok: true, queued: true });
});

/** Update connection-level fields (v0.1: rename institution). */
ownerApi.patch("/connections/:id", async (c) => {
  const id = c.req.param("id");
  if (!UUID_RE.test(id)) return jsonError("invalid id");
  const b = await body<{ institution_name?: string }>(c);
  if (typeof b.institution_name === "string") {
    await exec(sql`update fin_connections set institution_name = ${b.institution_name.slice(0, 100)} where id = ${id}`);
  }
  return c.json({ ok: true });
});

/** Disconnect (revokes at the provider, e.g. stops Plaid billing). ?keep_history=1 keeps past data. */
ownerApi.delete("/connections/:id", async (c) => {
  const id = c.req.param("id");
  if (!UUID_RE.test(id)) return jsonError("invalid id");
  return c.json(await disconnectConnection(id, { keepHistory: c.req.query("keep_history") === "1" }));
});

/** multipart: file (the CSV, optionally gzipped), has_header ("1" | "0", optional override).
 *  Returns the parsed preview and auto-detected column mapping. Stateless: nothing is stored. */
ownerApi.post("/csv/preview", async (c) => {
  if (Number(c.req.header("content-length") ?? 0) > MAX_BYTES + 256 * 1024) return jsonError("That file is over the 5 MB limit.", 413);
  try {
    const form = await c.req.formData();
    const { text, name } = await readUpload(form.get("file"));
    const h = form.get("has_header");
    return c.json({ fileName: name, ...previewCsv(text, h === "1" ? true : h === "0" ? false : undefined) });
  } catch (e) {
    if (e instanceof CsvError) return jsonError(e.message, 422);
    throw e;
  }
});

/** multipart: file, options (JSON: { mapping, target: { kind: "new", account } | { kind: "existing", connectionId }, dryRun? }).
 *  The file is re-parsed and everything re-validated here; the browser's preview is never trusted. */
ownerApi.post("/csv/import", async (c) => {
  if (Number(c.req.header("content-length") ?? 0) > MAX_BYTES + 256 * 1024) return jsonError("That file is over the 5 MB limit.", 413);
  try {
    const form = await c.req.formData();
    const { text, name } = await readUpload(form.get("file"));
    let options: { mapping?: unknown; target?: unknown; dryRun?: unknown };
    try { options = JSON.parse(String(form.get("options") ?? "{}")); } catch { return jsonError("Bad options."); }
    const summary = await runImport({ text, fileName: name, mapping: options.mapping, target: options.target, dryRun: options.dryRun === true });
    return c.json({ ok: true, summary });
  } catch (e) {
    if (e instanceof CsvError) return jsonError(e.message, 422);
    if (e instanceof ZodError) return jsonError(e.issues[0]?.message ?? "Invalid request.", 400);
    throw e;
  }
});

// ---------- self-authenticating ----------
export const publicApi = new Hono<WebEnv>();

/** Incoming provider webhooks. The provider verifies the signature and tells us what to do. */
publicApi.post("/webhooks/:provider", async (c) => {
  const provider = c.req.param("provider");
  let p;
  try {
    p = getProvider(provider);
  } catch {
    return c.text("unknown provider", 404);
  }
  if (!p.webhook) return c.text("not supported", 404);
  const raw = await c.req.text();
  let evt;
  try {
    evt = await p.webhook(await providerCtx(p), c.req.raw, raw);
  } catch {
    evt = null;
  }
  if (!evt) return c.text("ignored", 200);

  const conn = await first<{ id: string }>(sql`select id from fin_connections where provider = ${provider} and external_id = ${evt.externalId}`);
  if (!conn) return c.json({ ok: true, ignored: "unknown connection" });
  const id = String(conn.id);
  if (evt.action === "needs_reauth") {
    await exec(sql`update fin_connections set status = 'needs_reauth', error = ${evt.message ?? null} where id = ${id}`);
  } else if (evt.action === "sync") {
    background(c, () => syncAll("webhook", { connectionId: id }));
  }
  return c.json({ ok: true });
});

/**
 * One connection per invocation: the target of runScheduledSync's fan-out (lib/sync.ts). Authenticates with the
 * derived "cron" bearer token (src/app.ts must not put the passkey gate in front of /api/cron/*).
 * Answers 202 immediately and does the sync in the background, so the dispatcher never waits on it.
 */
publicApi.post("/cron/connection", async (c) => {
  let token: string;
  try { token = cronToken(); } catch { return c.text("not configured", 503); }
  if (!safeEqual(c.req.header("authorization") ?? "", `Bearer ${token}`)) return c.text("unauthorized", 401);
  const b = await body<{ id?: unknown }>(c);
  if (typeof b.id !== "string" || !/^[0-9a-f-]{36}$/i.test(b.id)) return c.text("bad id", 400);
  const id = b.id;
  background(c, () => syncAll("cron", { connectionId: id }));
  return c.json({ ok: true, accepted: id }, 202);
});
