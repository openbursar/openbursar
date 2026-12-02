// The web layer: a Hono app. src/app.ts mounts it behind the OAuth provider and the passkey session gate
// (`web.fetch(req, env, ctx)`); it has nothing runtime-specific in it, so the same app can be served from Node.
//
//   pages ................. server-rendered with hono/jsx (src/web/pages, src/ui); interactivity is islands (src/islands)
//   /actions/* ............ what the Next.js server actions were: JSON routes for islands, plain form posts (src/web/actions.ts)
//   /api/* ................ route handlers: connect, connections, csv, webhooks, cron (src/web/api.ts)
//   /assets/* ............. static (the client bundle and CSS), served by the platform's assets layer, not by this app
import { Hono } from "hono";
import type { Child } from "hono/jsx";
import { ownerFromRequest, requestOrigin } from "@/lib/owner";
import { errorResponse, jsonError } from "@/lib/http";
import { actions } from "./actions";
import { ownerApi, publicApi } from "./api";
import { pluginConfigApi } from "./plugin-config";
import type { C, WebEnv } from "./ctx";
import { render } from "./layout";
import { AppShell } from "./shell";
import { ConnectAiPage } from "./pages/connect";
import { ConsentPage } from "./pages/consent";
import { ImportPage } from "./pages/import";
import { InvestmentsPage } from "./pages/investments";
import { LoginPage } from "./pages/login";
import { OverviewPage } from "./pages/overview";
import { PlaidOAuthReturnPage } from "./pages/plaid-return";
import { SettingsPage } from "./pages/settings";
import { SetupPage } from "./pages/setup";
import { SpendingPage } from "./pages/spending";
import { TransactionsPage } from "./pages/transactions";


const UNSAFE = new Set(["POST", "PUT", "PATCH", "DELETE"]);
/** Routes that authenticate themselves (provider signature, bearer token) and are called server-to-server. */
const SELF_AUTH = /^\/api\/(webhooks|cron)\//;

export function createWeb() {
  const web = new Hono<WebEnv>();
  web.onError((e, c) => (c.req.path.startsWith("/api/") || c.req.path.startsWith("/actions/") ? errorResponse(e, c) : (console.error(e), c.text("Something went wrong.", 500))));

  // CSRF: state-changing requests must come from our own origin (the session cookie is SameSite=Lax as a second layer).
  web.use("*", async (c, next) => {
    if (UNSAFE.has(c.req.method) && !SELF_AUTH.test(c.req.path)) {
      const origin = c.req.header("origin");
      if (origin !== new URL(c.req.url).origin && origin !== requestOrigin(c.req.raw)) return c.text("Bad origin", 403);
    }
    await next();
  });
  web.use("*", async (c, next) => {
    c.set("owner", await ownerFromRequest(c.req.raw));
    await next();
  });

  // ---- owner-only JSON (actions + api) ----
  const needOwner = async (c: C, next: () => Promise<void>) => (c.get("owner") ? next() : jsonError("unauthorized", 401));
  web.use("/actions/*", needOwner);
  web.use("/api/connect/*", needOwner);
  web.use("/api/connections/*", needOwner);
  web.use("/api/csv/*", needOwner);
  web.route("/actions", actions);
  web.route("/api", ownerApi);
  web.route("/api", pluginConfigApi);
  web.route("/api", publicApi);

  // ---- pages ----
  const toLogin = (c: C) => c.redirect(`/login?next=${encodeURIComponent(c.req.path + new URL(c.req.url).search)}`);
  /** A page inside the app frame (masthead + nav row, tab bar on phone). */
  const appPage = (title: string, Page: (c: C) => Promise<Child | Response>, { wide = false }: { wide?: boolean } = {}) => async (c: C) => {
    if (!c.get("owner")) return toLogin(c);
    const page = await Page(c);
    return page instanceof Response ? page : render(c, title, <AppShell c={c} wide={wide}>{page}</AppShell>);
  };
  /** A page on its own (setup, sign-in, consent). */
  const barePage = (title: string, Page: (c: C) => Child | Response | Promise<Child | Response>, { auth }: { auth: boolean }) => async (c: C) => {
    if (auth && !c.get("owner")) return toLogin(c);
    const page = await Page(c);
    return page instanceof Response ? page : render(c, title, page);
  };

  web.get("/", appPage("Overview", OverviewPage));
  web.get("/transactions", appPage("Transactions", TransactionsPage, { wide: true }));
  web.get("/spending", appPage("Spending", SpendingPage));
  web.get("/investments", appPage("Investments", InvestmentsPage));
  web.get("/settings", appPage("Settings", SettingsPage));
  web.get("/settings/connect", appPage("Connect your AI", ConnectAiPage));
  web.get("/settings/import", appPage("Import CSV", ImportPage));
  web.get("/setup", barePage("Setup", SetupPage, { auth: true }));
  web.get("/login", barePage("Sign in", LoginPage, { auth: false }));
  web.get("/oauth/consent", barePage("Authorize access", ConsentPage, { auth: true }));
  web.get("/plaid/oauth-return", barePage("Finishing bank connection", PlaidOAuthReturnPage, { auth: true }));

  web.notFound((c) => (c.req.path.startsWith("/api/") ? jsonError("not found", 404) : render(c, "Not found", (
    <main className="center-page"><div className="auth-card"><h1>Page not found</h1><p><a className="card-link" href="/">Back to the dashboard</a></p></div></main>
  ), 404)));
  return web;
}

export const web = createWeb();
