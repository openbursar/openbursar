import { ACCESS_TTL_S, CORS, preflight, REFRESH_TTL_S } from "@/lib/auth";
import { randomToken, sha256b64url, sha256hex } from "@/lib/crypto";
import { db } from "@/lib/db";

export const OPTIONS = preflight;

const err = (error: string, error_description?: string, status = 400) =>
  Response.json({ error, error_description }, { status, headers: { ...CORS, "cache-control": "no-store" } });

async function params(req: Request): Promise<Record<string, string>> {
  const ct = req.headers.get("content-type") ?? "";
  const out: Record<string, string> = {};
  if (ct.includes("application/json")) Object.assign(out, await req.json());
  else (await req.formData()).forEach((v, k) => (out[k] = String(v)));
  // client_secret_basic: we only need the client_id from it (public clients, no secrets issued).
  const basic = req.headers.get("authorization")?.match(/^Basic\s+(.+)$/i);
  if (basic && !out.client_id) out.client_id = decodeURIComponent(atob(basic[1]).split(":")[0]);
  return out;
}

async function issue(clientId: string) {
  const sql = db();
  const access = randomToken(32);
  const refresh = randomToken(32);
  await sql`
    insert into fin.oauth_tokens (token_hash, kind, client_id, expires_at) values
      (${sha256hex(access)}, 'access', ${clientId}, now() + make_interval(secs => ${ACCESS_TTL_S})),
      (${sha256hex(refresh)}, 'refresh', ${clientId}, now() + make_interval(secs => ${REFRESH_TTL_S}))`;
  await sql`delete from fin.oauth_tokens where expires_at < now() - interval '7 days'`;
  return Response.json(
    { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL_S, refresh_token: refresh, scope: "finance:read" },
    { headers: { ...CORS, "cache-control": "no-store" } },
  );
}

export async function POST(req: Request) {
  const p = await params(req);
  const sql = db();

  if (p.grant_type === "authorization_code") {
    if (!p.code || !p.code_verifier || !p.client_id) return err("invalid_request", "code, code_verifier, client_id required");
    // Single-use: mark used atomically and read it back.
    const [c] = await sql<{ client_id: string; redirect_uri: string; code_challenge: string }[]>`
      update fin.oauth_codes set used = true
      where code_hash = ${sha256hex(p.code)} and not used and expires_at > now()
      returning client_id, redirect_uri, code_challenge`;
    if (!c) return err("invalid_grant", "code invalid, expired or already used");
    if (c.client_id !== p.client_id) return err("invalid_grant", "client mismatch");
    if (p.redirect_uri && p.redirect_uri !== c.redirect_uri) return err("invalid_grant", "redirect_uri mismatch");
    if (sha256b64url(p.code_verifier) !== c.code_challenge) return err("invalid_grant", "PKCE verification failed");
    return issue(c.client_id);
  }

  if (p.grant_type === "refresh_token") {
    if (!p.refresh_token) return err("invalid_request", "refresh_token required");
    // Rotate: revoke the presented refresh token, issue a new pair.
    const [t] = await sql<{ client_id: string }[]>`
      update fin.oauth_tokens set revoked = true
      where token_hash = ${sha256hex(p.refresh_token)} and kind = 'refresh' and not revoked and expires_at > now()
      returning client_id`;
    if (!t) return err("invalid_grant", "refresh token invalid or expired");
    if (p.client_id && p.client_id !== t.client_id) return err("invalid_grant", "client mismatch");
    return issue(t.client_id);
  }

  return err("unsupported_grant_type");
}
