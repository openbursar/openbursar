import { createRemoteJWKSet, jwtVerify } from "jose";
import { db } from "./db";
import { env } from "./env";
import { safeEqual } from "./crypto";

export const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, mcp-protocol-version, mcp-session-id, last-event-id",
  "access-control-expose-headers": "mcp-session-id, www-authenticate",
};
export const preflight = () => new Response(null, { status: 204, headers: CORS });

export const issuer = () => `${env.supabaseUrl}/auth/v1`;

let jwks: ReturnType<typeof createRemoteJWKSet> | undefined;
const getJwks = () => (jwks ??= createRemoteJWKSet(new URL(`${issuer()}/.well-known/jwks.json`)));

/** True if this Supabase user (by id or email) is an owner of this deployment. */
export async function isOwner(userId: string | undefined, email: string | undefined): Promise<boolean> {
  if (email && env.ownerEmails.includes(email.toLowerCase())) return true;
  if (!userId) return false;
  const rows = await db()`select 1 from fin.members where user_id = ${userId}`;
  return rows.length > 0;
}

/** Record an owner on login so tokens without an email claim still resolve. */
export async function rememberOwner(userId: string, email: string) {
  await db()`
    insert into fin.members (user_id, email) values (${userId}, ${email.toLowerCase()})
    on conflict (user_id) do update set email = excluded.email`;
}

export type Caller = { kind: "static" } | { kind: "oauth"; userId: string; clientId?: string };

/**
 * MCP auth: a Supabase-issued access token (OAuth 2.1 server) for an owner,
 * or the optional static MCP_TOKEN.
 */
export async function verifyBearer(req: Request): Promise<Caller | null> {
  const m = req.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i);
  if (!m) return null;
  const token = m[1].trim();
  if (env.mcpToken && safeEqual(token, env.mcpToken)) return { kind: "static" };
  try {
    const { payload } = await jwtVerify(token, getJwks(), { issuer: issuer() });
    const userId = payload.sub;
    const email = typeof payload.email === "string" ? payload.email : undefined;
    if (!userId || !(await isOwner(userId, email))) return null;
    return { kind: "oauth", userId, clientId: typeof payload.client_id === "string" ? payload.client_id : undefined };
  } catch {
    return null;
  }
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
