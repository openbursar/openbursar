import { CORS, preflight } from "@/lib/auth";
import { env } from "@/lib/env";

export const OPTIONS = preflight;
export function GET() {
  const b = env.baseUrl;
  return Response.json(
    {
      issuer: b,
      authorization_endpoint: `${b}/oauth/authorize`,
      token_endpoint: `${b}/oauth/token`,
      registration_endpoint: `${b}/oauth/register`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
      scopes_supported: ["finance:read"],
    },
    { headers: CORS },
  );
}
