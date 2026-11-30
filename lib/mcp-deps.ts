// Stand-in for the sync core's `recentRefresh()` (lib/sync.ts on work/cf-foundation), same signature.
// TODO(merge): delete this file and import { recentRefresh } from "./sync" in lib/mcp.ts.
import { getCloudflareContext } from "@opennextjs/cloudflare";
import type { D1Like } from "./auth/types";

const COOLDOWN_MS = 5 * 60_000;

/** The most recent "refresh" run inside the cooldown window, or undefined. */
export async function recentRefresh(): Promise<{ started_at: string } | undefined> {
  const db = (getCloudflareContext().env as unknown as { DB: D1Like }).DB;
  const since = new Date(Date.now() - COOLDOWN_MS).toISOString();
  return (await db.prepare("select started_at from fin_sync_runs where kind = 'refresh' and started_at > ?1 order by started_at desc limit 1")
    .bind(since).first<{ started_at: string }>()) ?? undefined;
}
