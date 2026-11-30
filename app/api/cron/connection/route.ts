import { safeEqual } from "@/lib/crypto";
import { runInBackground } from "@/lib/background";
import { cronToken, syncAll } from "@/lib/sync";

export const dynamic = "force-dynamic";

/**
 * One connection per invocation: the target of runScheduledSync's fan-out (lib/sync.ts). Authenticates with the
 * derived "cron" bearer token (the Worker entry must not put the passkey gate in front of /api/cron/*).
 * Answers 202 immediately and does the sync in this invocation's waitUntil, so the dispatcher never waits on it.
 */
export async function POST(req: Request) {
  let token: string;
  try { token = cronToken(); } catch { return new Response("not configured", { status: 503 }); }
  if (!safeEqual(req.headers.get("authorization") ?? "", `Bearer ${token}`)) return new Response("unauthorized", { status: 401 });
  const body = (await req.json().catch(() => ({}))) as { id?: unknown };
  if (typeof body.id !== "string" || !/^[0-9a-f-]{36}$/i.test(body.id)) return new Response("bad id", { status: 400 });
  runInBackground(() => syncAll("cron", { connectionId: body.id as string }));
  return Response.json({ ok: true, accepted: body.id }, { status: 202 });
}
