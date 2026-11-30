// /authorize: the consent step of the OAuth flow for MCP clients. Needs the owner's passkey session.
//   GET  parse the request, show "Allow <client> to read your finances?" (rendered by the web app's /oauth/consent page,
//        with a plain built-in fallback if that cannot render it)
//   POST approve or deny (an ordinary form post, so the page also works without JS)
import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { AuthorizationError } from "@cloudflare/workers-oauth-provider";
import { b64u } from "../lib/auth/core";
import { sessionFromRequest } from "../lib/auth/session";
import type { AuthEnv } from "../lib/auth/types";

export const CONSENT_HEADER = "x-ob-consent";
export const consentScopeLabels: Record<string, string> = { "mcp:read": "Read your balances, transactions and holdings" };

export type ConsentInfo = {
  handle: string; clientName: string; clientDomain?: string; redirectUri: string; redirectHost: string; loopback: boolean; scope: string[];
};
type Env = AuthEnv & { OAUTH_PROVIDER: OAuthHelpers };
type Fetcher = { fetch(req: Request, env: any, ctx: any): Promise<Response> | Response };

const esc = (x: string) => x.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function plainPage(status: number, title: string, bodyHtml: string, extra?: Headers): Response {
  const h = new Headers(extra);
  h.set("content-type", "text/html; charset=utf-8");
  h.set("cache-control", "no-store");
  h.set("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'");
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<body style="font:16px/1.5 system-ui,sans-serif;max-width:30rem;margin:3rem auto;padding:0 16px">${bodyHtml}</body></html>`, { status, headers: h });
}

const expired = () => plainPage(400, "Request expired", "<h1>This request has expired</h1><p>Go back to the app and try connecting again.</p>");

/** Minimal consent page, used only if the web app's page cannot be rendered. Same facts, same two buttons. */
function fallbackConsent(c: ConsentInfo, headers: Headers): Response {
  const insecure = !c.loopback && !c.redirectUri.startsWith("https:");
  return plainPage(200, "Authorize access", `<h1>Allow ${esc(c.clientName)} to read your finances?</h1>
<p>It will return to <b style="font-size:1.25em">${esc(c.redirectHost)}</b></p>
<p><small>The app chose its own name; it is not verified. Check the address above.</small></p>
${insecure ? "<p><b>Insecure address.</b> Only allow this if you set it up yourself.</p>" : ""}
<form method="post" action="/authorize"><input type="hidden" name="handle" value="${esc(c.handle)}">
<p><button name="decision" value="deny" style="padding:.6em 1.2em;font-size:1em">Deny</button>
<button name="decision" value="allow" style="padding:.6em 1.2em;font-size:1em">Allow</button></p></form>`, headers);
}

export async function handleAuthorize(req: Request, env: Env, ctx: unknown, web: Fetcher): Promise<Response> {
  const url = new URL(req.url);
  const sess = await sessionFromRequest(req, env);
  if (!sess) {
    if (req.method !== "GET") return new Response("Sign in first", { status: 401 });
    return Response.redirect(new URL("/login?next=" + encodeURIComponent(url.pathname + url.search), url).toString(), 302);
  }
  const oauth = env.OAUTH_PROVIDER;

  if (req.method === "GET") {
    let info: ConsentInfo, headers: Headers;
    try {
      const ar = await oauth.parseAuthRequest(req);
      const d = await oauth.describeConsent(ar);
      const tx = await oauth.beginConsent(ar);
      headers = tx.headers;
      info = { handle: tx.handle, clientName: d.clientName, clientDomain: d.clientDomain, redirectUri: d.redirectUri, redirectHost: d.redirectHost, loopback: d.redirectIsLoopback, scope: d.scope };
    } catch (e) {
      // Do NOT redirect to the client's redirect_uri here: an invalid request must not bounce to an unvalidated address.
      return plainPage(400, "Invalid request", `<h1>This connection request is not valid</h1><p>${esc((e as Error).message ?? "Invalid request")}</p>`);
    }
    try {
      const inner = new Request(new URL("/oauth/consent", url), {
        headers: { cookie: req.headers.get("cookie") ?? "", [CONSENT_HEADER]: b64u(new TextEncoder().encode(JSON.stringify(info))) },
      });
      const res = await web.fetch(inner, env, ctx);
      if (res.status === 200) {
        const out = new Headers(res.headers);
        for (const [k, v] of headers) k.toLowerCase() === "set-cookie" ? out.append(k, v) : out.set(k, v);
        out.set("cache-control", "no-store");
        return new Response(res.body, { status: 200, headers: out });
      }
    } catch (e) {
      console.error("consent page render failed, using fallback:", (e as Error).message);
    }
    return fallbackConsent(info, headers);
  }

  if (req.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { allow: "GET, POST" } });
  if (req.headers.get("origin") !== url.origin) return new Response("Bad origin", { status: 403 });
  const form = await req.formData();
  const handle = String(form.get("handle") ?? "");
  try {
    if (form.get("decision") !== "allow") {
      const denied = await oauth.denyConsent(req, handle);
      return new Response(null, { status: 302, headers: denied.headers });
    }
    const approved = await oauth.approveConsent(req, handle);
    const client = await oauth.lookupClient(approved.request.clientId).catch(() => null);
    const { redirectTo } = await oauth.completeAuthorization({
      request: approved.request,
      userId: sess.owner,
      metadata: { clientName: client?.clientName ?? null, grantedAt: new Date().toISOString() },
      scope: approved.request.scope,
      props: { userId: sess.owner },
    });
    approved.headers.set("Location", redirectTo);
    return new Response(null, { status: 302, headers: approved.headers });
  } catch (e) {
    if (e instanceof AuthorizationError) return expired();
    throw e;
  }
}
