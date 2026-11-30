import { createHmac } from "node:crypto";
import { db } from "./db";
import { env } from "./env";
import { safeEqual, sha256hex } from "./crypto";

export const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, mcp-protocol-version, mcp-session-id, last-event-id",
  "access-control-expose-headers": "mcp-session-id, www-authenticate",
};

export const preflight = () => new Response(null, { status: 204, headers: CORS });

export const ACCESS_TTL_S = 24 * 3600;
export const REFRESH_TTL_S = 180 * 24 * 3600;

/** Admin password check with a simple global lockout (10 failures / 15 min). */
export async function checkAdminPassword(pw: string): Promise<{ ok: boolean; locked?: boolean }> {
  const sql = db();
  const [{ n }] = await sql<{ n: number }[]>`
    select count(*)::int as n from fin.auth_failures where at > now() - interval '15 minutes'`;
  if (n >= 10) return { ok: false, locked: true };
  if (safeEqual(pw, env.adminPassword)) return { ok: true };
  await sql`insert into fin.auth_failures default values`;
  await sql`delete from fin.auth_failures where at < now() - interval '1 day'`;
  return { ok: false };
}

/** Short-lived HMAC-signed session used between /link and /api/plaid/* calls. */
export function signSession(ttlSeconds = 900): string {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const sig = createHmac("sha256", env.tokenEncKey).update(`admin.${exp}`).digest("base64url");
  return `${exp}.${sig}`;
}

export function verifySession(token: string | null | undefined): boolean {
  if (!token) return false;
  const [exp, sig] = token.split(".");
  if (!exp || !sig || Number(exp) < Date.now() / 1000) return false;
  const want = createHmac("sha256", env.tokenEncKey).update(`admin.${exp}`).digest("base64url");
  return safeEqual(sig, want);
}

/** Accepts the static MCP_TOKEN or a live OAuth access token. */
export async function verifyBearer(req: Request): Promise<boolean> {
  const h = req.headers.get("authorization");
  const m = h?.match(/^Bearer\s+(.+)$/i);
  if (!m) return false;
  const token = m[1].trim();
  if (env.mcpToken && safeEqual(token, env.mcpToken)) return true;
  const rows = await db()`
    select 1 from fin.oauth_tokens
    where token_hash = ${sha256hex(token)} and kind = 'access' and not revoked and expires_at > now()`;
  return rows.length > 0;
}

export function unauthorized(): Response {
  return new Response(JSON.stringify({ error: "unauthorized" }), {
    status: 401,
    headers: {
      ...CORS,
      "content-type": "application/json",
      "www-authenticate": `Bearer resource_metadata="${env.baseUrl}/.well-known/oauth-protected-resource"`,
    },
  });
}

export function isAllowedRedirect(uri: string): boolean {
  try {
    const u = new URL(uri);
    if (u.protocol === "https:" && ["claude.ai", "claude.com"].includes(u.hostname) && u.pathname === "/api/mcp/auth_callback")
      return true;
    // Local clients (Claude Code, MCP Inspector) use loopback callbacks.
    if (u.protocol === "http:" && ["localhost", "127.0.0.1"].includes(u.hostname)) return true;
    return false;
  } catch {
    return false;
  }
}
