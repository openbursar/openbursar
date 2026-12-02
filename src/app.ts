// The Worker, assembled from injected parts so the same code runs in production (src/worker.ts), and in tests
// (tests/auth, with a stub web layer).
//
//   OAuthProvider (workers-oauth-provider)
//     /.well-known/*, /register, /token ........ the provider
//     /api/mcp ................................. protected API route -> MCP server (stateless)
//     everything else .......................... defaultHandler:
//        /auth/*  passkey ceremonies and sign out        (public, origin-checked)
//        /authorize  consent for MCP clients             (needs the passkey session)
//        /login, /assets/*, /api/webhooks/*, /api/cron/*   (public, passed to the web app; webhooks and cron
//                                                   authenticate themselves)
//        anything else                                   (needs the passkey session, then the web app)
import { OAuthProvider } from "@cloudflare/workers-oauth-provider";
import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { safeEqual } from "../lib/auth/core";
import { handlePasskeyRoute } from "../lib/auth/passkeys";
import { sessionFromRequest } from "../lib/auth/session";
import { maybeReset, ownerId } from "../lib/auth/store";
import type { AuthEnv, CtxLike } from "../lib/auth/types";
import { handleAuthorize } from "./authorize";
import { CORS, noteUse, serveMcp, unauthorizedJson, type McpCaller } from "./mcp-endpoint";
import { withSecurityHeaders } from "./security-headers";

export type WorkerEnv = AuthEnv & { OAUTH_KV: unknown; OAUTH_PROVIDER: OAuthHelpers; [binding: string]: unknown };
type WebApp = { fetch(req: Request, env: any, ctx: any): Promise<Response> | Response };

export interface Deps {
  /** The dashboard: the Hono web app (src/web/app.tsx). */
  web: WebApp;
  buildServer: () => Promise<McpServer>;
  runScheduledSync: (env: any, ctx: CtxLike) => Promise<unknown>;
}

export const MCP_PATH = "/api/mcp";
const SCOPE = "mcp:read";

/** Headers only this Worker may set on requests it passes inward. */
const INTERNAL = /^x-ob-/i;
function scrub(req: Request): Request {
  let dirty = false;
  for (const k of req.headers.keys()) if (INTERNAL.test(k)) dirty = true;
  if (!dirty) return req;
  const h = new Headers(req.headers);
  for (const k of [...h.keys()]) if (INTERNAL.test(k)) h.delete(k);
  return new Request(req, { headers: h });
}

const isPublicPath = (p: string) =>
  p === "/login" || p.startsWith("/assets/") || p.startsWith("/api/webhooks/") || p.startsWith("/api/cron/") ||
  p === "/favicon.ico" || p === "/robots.txt" || /^\/(icon|apple-icon|manifest)[\w.-]*$/.test(p);

const redirectToLogin = (url: URL) =>
  Response.redirect(new URL("/login?next=" + encodeURIComponent(url.pathname + url.search), url).toString(), 302);

/** Public liveness check for container healthchecks and uptime monitors: 200 when the database answers `select 1`. */
async function healthz(env: WorkerEnv): Promise<Response> {
  const h = { "content-type": "application/json", "cache-control": "no-store" };
  try {
    await env.DB.prepare("select 1").first();
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: h });
  } catch {
    return new Response(JSON.stringify({ ok: false }), { status: 503, headers: h });
  }
}

export function createWorker(deps: Deps) {
  const defaultHandler = {
    async fetch(request: Request, env: WorkerEnv, ctx: CtxLike): Promise<Response> {
      const req = scrub(request);
      const url = new URL(req.url);
      const path = url.pathname;
      await maybeReset(env);

      if (path.startsWith("/auth/")) return (await handlePasskeyRoute(req, env)) ?? new Response("Not found", { status: 404 });
      if (path === "/authorize") return handleAuthorize(req, env, ctx, deps.web);

      if (isPublicPath(path)) return deps.web.fetch(req, env, ctx);

      const sess = await sessionFromRequest(req, env);
      if (!sess) {
        if (!path.startsWith("/api/") && (req.method === "GET" || req.method === "HEAD")) return redirectToLogin(url);
        return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401, headers: { "content-type": "application/json" } });
      }
      const res = await deps.web.fetch(req, env, ctx);
      if (!sess.renew) return res;
      // Rolling expiry: hand the browser a fresh cookie (at most about once a day of use).
      const out = new Response(res.body, res);
      out.headers.append("set-cookie", sess.renew);
      return out;
    },
  };

  const providers = new Map<string, OAuthProvider<WorkerEnv>>();
  // The canonical resource/issuer URL is fixed per OAuthProvider instance, but a one-click deploy does not know its own
  // hostname at build time. So the provider is built lazily per request origin (cached in the isolate).
  function providerFor(origin: string): OAuthProvider<WorkerEnv> {
    let p = providers.get(origin);
    if (p) return p;
    p = new OAuthProvider<WorkerEnv>({
      apiRoute: MCP_PATH,
      apiHandler: {
        async fetch(req: Request, env: WorkerEnv, ctx: any) {
          const props = (ctx?.props ?? {}) as { userId?: string; clientId?: string; grantId?: string; static?: boolean };
          let caller: McpCaller;
          if (props.static) {
            caller = { kind: "static" };
          } else {
            // A grant only works while the owner it was issued to still exists: RESET_OWNER kills every old MCP token.
            if (!props.userId || props.userId !== (await ownerId(env.DB))) return unauthorizedJson("owner changed, reconnect");
            caller = { kind: "oauth", userId: props.userId, clientId: props.clientId, grantId: props.grantId };
          }
          if (req.method === "POST") noteUse(env.DB, ctx as CtxLike, caller, caller.kind === "static" ? "static token" : props.clientId ?? "unknown client");
          return serveMcp(req, deps.buildServer);
        },
      } as any,
      defaultHandler: defaultHandler as any,
      authorizeEndpoint: "/authorize",
      tokenEndpoint: "/token",
      clientRegistrationEndpoint: "/register",
      scopesSupported: [SCOPE],
      resourceMetadata: { resource: origin + MCP_PATH, authorization_servers: [origin], resource_name: "OpenBursar" },
      // Optional static bearer for scripts (MCP_TOKEN), checked only when the token is not one the provider issued.
      resolveExternalToken: async ({ token, env }: { token: string; env: unknown }) => {
        const t = (env as WorkerEnv).MCP_TOKEN;
        if (t && t.length >= 16 && (await safeEqual(token, t))) return { props: { static: true }, audience: origin + MCP_PATH };
        return null;
      },
      // Put the client and grant ids on the access token's props so "last used" can be attributed per client.
      tokenExchangeCallback: ({ props, clientId, grantId }: { props?: object; clientId: string; grantId: string }) => ({ accessTokenProps: { ...(props ?? {}), clientId, grantId } }),
    } as any);
    providers.set(origin, p);
    return p;
  }

  return {
    async fetch(req: Request, env: WorkerEnv, ctx: CtxLike): Promise<Response> {
      const u = new URL(req.url);
      let res: Response;
      if (u.pathname === "/healthz" && (req.method === "GET" || req.method === "HEAD")) {
        res = await healthz(env);
      } else if (u.pathname === "/.well-known/oauth-protected-resource" && req.method === "GET") {
        // Root form of RFC 9728 metadata (the provider only serves the path form), for clients that probe it without
        // following WWW-Authenticate.
        res = Response.json({ resource: u.origin + MCP_PATH, authorization_servers: [u.origin], bearer_methods_supported: ["header"], resource_name: "OpenBursar" });
      } else {
        res = await providerFor(u.origin).fetch(req, env, ctx as any);
      }
      return withSecurityHeaders(res);
    },
    async scheduled(_event: unknown, env: WorkerEnv, ctx: CtxLike) {
      ctx.waitUntil(deps.runScheduledSync(env, ctx).catch((e) => console.error("scheduled sync failed:", (e as Error).message)));
    },
  };
}

export { CORS };
