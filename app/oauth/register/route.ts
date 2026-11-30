import { CORS, isAllowedRedirect, preflight } from "@/lib/auth";
import { randomToken } from "@/lib/crypto";
import { db } from "@/lib/db";

export const OPTIONS = preflight;

/** RFC 7591 Dynamic Client Registration. Open, but only allowlisted redirect URIs. */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { redirect_uris?: string[]; client_name?: string };
  const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
  if (!uris.length || !uris.every(isAllowedRedirect)) {
    return Response.json(
      { error: "invalid_redirect_uri", error_description: "redirect_uris must be claude.ai/claude.com callbacks or loopback" },
      { status: 400, headers: CORS },
    );
  }
  const clientId = `c_${randomToken(16)}`;
  const name = (body.client_name ?? "").slice(0, 200) || null;
  await db()`insert into fin.oauth_clients (client_id, client_name, redirect_uris) values (${clientId}, ${name}, ${uris})`;
  return Response.json(
    {
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: name ?? undefined,
      redirect_uris: uris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
    { status: 201, headers: CORS },
  );
}
