import { CORS, issuer, preflight } from "@/lib/auth";
import { env } from "@/lib/env";

export const OPTIONS = preflight;

/** RFC 9728: tells MCP clients that Supabase Auth is the authorization server. */
export function GET() {
  return Response.json(
    {
      resource: `${env.baseUrl}/api/mcp`,
      authorization_servers: [issuer()],
      bearer_methods_supported: ["header"],
      resource_name: "Open Ledger",
    },
    { headers: CORS },
  );
}
