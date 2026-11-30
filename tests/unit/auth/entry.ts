// Worker bundled for the auth tests: the real src/app.ts and lib/mcp.ts; the web app and the data layer are stubs.
import { createWorker } from "../../../src/app";
import { buildServer } from "../../../lib/mcp";
import { Hono } from "hono";
import { requireFreshAuth, type WebEnv } from "../../../src/web/ctx";
import { listGrants, revokeGrant } from "../../../lib/auth/grants";

// Test-only guarded action standing in for the first real caller of requireFreshAuth. The injected clock
// (`x-test-now`, unix seconds) exists only in this test entry, never in production routes.
const guarded = new Hono<WebEnv>().post("/__test/guarded", async (c) => {
  const hdr = c.req.header("x-test-now");
  const denied = await requireFreshAuth(c, hdr ? Number(hdr) : undefined);
  return denied ?? c.json({ ok: true });
});

const dashboard = {
  async fetch(req: Request, env: any, _ctx: unknown) {
    const url = new URL(req.url);
    // Test routes standing in for the Settings server actions (they use the same lib/auth/grants helpers).
    if (url.pathname === "/__test/guarded") return guarded.fetch(req, env, _ctx as any);
    if (url.pathname === "/__test/grants") return Response.json(await listGrants(env));
    if (url.pathname === "/__test/revoke") { await revokeGrant(env, url.searchParams.get("id")!); return Response.json({ ok: true }); }
    if (url.pathname === "/oauth/consent") {
      if (env.DASHBOARD_FAIL) return new Response("boom", { status: 500 });
      const hdr = req.headers.get("x-ob-consent");
      if (!hdr) return new Response("expired", { status: 400 });
      return new Response(`CONSENT-PAGE ${atob(hdr.replace(/-/g, "+").replace(/_/g, "/"))}`, { status: 200, headers: { "content-type": "text/html" } });
    }
    // Echo what the dashboard would see, so tests can check header scrubbing.
    return new Response(`DASHBOARD ${url.pathname} x-ob-consent=${req.headers.get("x-ob-consent") ?? "-"}`, { status: 200, headers: { "content-type": "text/html" } });
  },
};

export default createWorker({
  web: dashboard,
  buildServer,
  runScheduledSync: async (env: any) => { await env.DB.prepare("insert into fin_settings (key, value) values ('test_cron', '1') on conflict (key) do nothing").run(); },
});
