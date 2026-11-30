import { CORS, preflight } from "@/lib/auth";
import { env } from "@/lib/env";

export const OPTIONS = preflight;
export function GET() {
  return Response.json(
    {
      resource: `${env.baseUrl}/api/mcp`,
      authorization_servers: [env.baseUrl],
      bearer_methods_supported: ["header"],
      scopes_supported: ["finance:read"],
    },
    { headers: CORS },
  );
}
