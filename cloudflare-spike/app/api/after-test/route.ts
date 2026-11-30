import { after } from "next/server";
import { getCloudflareContext } from "@opennextjs/cloudflare";

// Mirrors app/api/mcp/route.ts: runtime + maxDuration exports and after() for deferred work (throttled "last used" write).
export const runtime = "nodejs";
export const maxDuration = 300;
export const dynamic = "force-dynamic";

export async function POST() {
  const { env } = getCloudflareContext();
  const t = new Date().toISOString();
  after(async () => {
    await new Promise((r) => setTimeout(r, 200)); // after the response is sent
    await env.DB.prepare("insert into fin_settings (key, value) values ('after_test', ?1) on conflict (key) do update set value = excluded.value").bind(JSON.stringify(t)).run();
  });
  return Response.json({ responded: t });
}
