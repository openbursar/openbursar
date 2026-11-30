// Run work after the response is sent. Under Workers this is ctx.waitUntil (via OpenNext's request context);
// elsewhere it falls back to next/server `after()`.
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { after } from "next/server";

export function runInBackground(work: Promise<unknown> | (() => Promise<unknown>)) {
  const p = typeof work === "function" ? work() : work;
  const guarded = p.catch((e) => console.error("background task failed", e));
  try {
    getCloudflareContext().ctx.waitUntil(guarded);
  } catch {
    try { after(() => guarded); } catch { /* no request scope: the promise simply runs */ }
  }
}
