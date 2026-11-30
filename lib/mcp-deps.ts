// Small D1 reads the MCP tools need that no foundation module provides yet.
// TODO(merge with work/cf-foundation): replace with the sync core's own helper (see "Requests to foundation").
import { getCloudflareContext } from "@opennextjs/cloudflare";
import type { D1Like } from "./auth/types";

/** ISO time of the newest `refresh` sync run inside the last `withinMs` milliseconds, or null. */
export async function recentRefresh(withinMs: number): Promise<string | null> {
  const db = (getCloudflareContext().env as unknown as { DB: D1Like }).DB;
  const since = new Date(Date.now() - withinMs).toISOString();
  const r = await db.prepare("select started_at from fin_sync_runs where kind = 'refresh' and started_at > ?1 order by started_at desc limit 1")
    .bind(since).first<{ started_at: string }>();
  return r?.started_at ?? null;
}
