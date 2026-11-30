import { after } from "next/server";
import { db } from "@/lib/db";
import { disconnectConnection, syncAll } from "@/lib/sync";
import { jsonError, ownerRoute, UUID_RE } from "@/lib/http";

export const maxDuration = 300;

/** Sync one connection now. */
export const POST = ownerRoute<{ id: string }>(async (_req, { id }) => {
  if (!UUID_RE.test(id)) return jsonError("invalid id");
  after(() => syncAll("refresh", { connectionId: id }));
  return Response.json({ ok: true, queued: true });
});

/** Update connection-level fields: { hidden_account_ids?: uuid[] } etc. (v0.1: rename institution) */
export const PATCH = ownerRoute<{ id: string }>(async (req, { id }) => {
  if (!UUID_RE.test(id)) return jsonError("invalid id");
  const body = (await req.json().catch(() => ({}))) as { institution_name?: string };
  if (typeof body.institution_name === "string") {
    await db()`update fin.connections set institution_name = ${body.institution_name.slice(0, 100)} where id = ${id}`;
  }
  return Response.json({ ok: true });
});

/** Disconnect (revokes at the provider, e.g. stops Plaid billing). ?keep_history=1 keeps past data. */
export const DELETE = ownerRoute<{ id: string }>(async (req, { id }) => {
  if (!UUID_RE.test(id)) return jsonError("invalid id");
  const keepHistory = new URL(req.url).searchParams.get("keep_history") === "1";
  return Response.json(await disconnectConnection(id, { keepHistory }));
});
