import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { safeEqual } from "@/lib/crypto";
import { syncAll } from "@/lib/sync";

export const maxDuration = 300;

/**
 * Daily: sync everything and write balance + holdings snapshots (the source of all history).
 * With CRON_SECRET set, Vercel sends it as a bearer token and it is required. Without it (zero-config
 * deploys), the route is open but rate-limited to one run per 6 hours; the worst case is an extra sync.
 */
export async function GET(req: Request) {
  if (env.cronSecret) {
    if (!safeEqual(req.headers.get("authorization") ?? "", `Bearer ${env.cronSecret}`)) return new Response("unauthorized", { status: 401 });
  } else {
    const [recent] = await db()`select 1 from fin.sync_runs where kind = 'cron' and started_at > now() - interval '6 hours' limit 1`;
    if (recent) return Response.json({ ok: true, skipped: "ran recently" });
  }
  const results = await syncAll("cron");
  return Response.json({ ok: true, results });
}
