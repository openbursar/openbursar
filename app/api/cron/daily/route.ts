import { env } from "@/lib/env";
import { safeEqual } from "@/lib/crypto";
import { syncAll } from "@/lib/sync";

export const maxDuration = 300;

/** Daily: sync everything and write balance + holdings snapshots (the source of all history). */
export async function GET(req: Request) {
  const auth = req.headers.get("authorization") ?? "";
  if (!env.cronSecret || !safeEqual(auth, `Bearer ${env.cronSecret}`)) return new Response("unauthorized", { status: 401 });
  const results = await syncAll("cron", { recurring: true });
  return Response.json({ ok: true, results });
}
