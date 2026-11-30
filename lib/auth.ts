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

/**
 * Ownership is bound to Supabase user ids in fin.members. The email allowlist is only
 * consulted to *admit* a user on a login with a confirmed email (see admitOwner); after
 * that the user id is the only authority, so a token's email claim is never trusted.
 */
export async function isOwner(userId: string | undefined): Promise<boolean> {
  if (!userId) return false;
  const rows = await db()`select 1 from fin.members where user_id = ${userId}`;
  return rows.length > 0;
}

/** Admit a signed-in user as an owner if their *confirmed* email is in OWNER_EMAILS. */
export async function admitOwner(user: { id: string; email?: string | null; email_confirmed_at?: string | null }): Promise<boolean> {
  if (await isOwner(user.id)) return true;
  const email = user.email?.toLowerCase();
  if (!email || !user.email_confirmed_at || !env.ownerEmails.includes(email)) return false;
  // One member row per email: a different user id for an already-admitted email is refused.
  const rows = await db()`
    insert into fin.members (user_id, email) values (${user.id}, ${email})
    on conflict (email) do nothing returning user_id`;
  return rows.length > 0;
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
    if (!userId || !(await isOwner(userId))) return null;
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
