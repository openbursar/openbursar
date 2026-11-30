// Worker entry (wrangler `main`). OAuthProvider in front, the Hono web app behind, a Cron Trigger for sync.
// All request logic lives in ./app.ts (auth, MCP) and ./web/app.tsx (pages, actions, API); this file wires in the
// D1 env binding, the MCP server and cron. Static files (/assets/*) are served by the `assets` binding before this runs.
import { bindEnv, type Env, type ExecutionContext } from "../lib/db";
import { buildServer } from "../lib/mcp";
import { registerPlugins } from "../lib/plugin/registry";
import { pluginModules } from "../plugins/.registry";
import { runScheduledSync } from "../lib/sync";
import { createWorker } from "./app";
import { web } from "./web/app";

registerPlugins(pluginModules);

const worker = createWorker({
  web,
  buildServer,
  runScheduledSync: (env, ctx) => runScheduledSync(env as unknown as Env, ctx as unknown as ExecutionContext),
});

export default {
  fetch(req: Request, env: Env, ctx: ExecutionContext) {
    bindEnv(env);
    return worker.fetch(req, env as never, ctx as never);
  },
  scheduled(event: unknown, env: Env, ctx: ExecutionContext) {
    bindEnv(env);
    return worker.scheduled(event, env as never, ctx as never);
  },
};
