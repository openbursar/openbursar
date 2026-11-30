import { CORS, issuer, preflight } from "@/lib/auth";
import { env } from "@/lib/env";

export const OPTIONS = preflight;

/** RFC 9728: tells MCP clients that Supabase Auth is the authorization server. */
export function GET() {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL && !process.env.SUPABASE_URL) {
    return Response.json({ error: "not_configured", error_description: "Supabase isn't connected yet; see /setup" }, { status: 503, headers: CORS });
  }
  return Response.json(
    {
      resource: `${env.baseUrl}/api/mcp`,
      authorization_servers: [issuer()],
      bearer_methods_supported: ["header"],
      resource_name: "OpenBursar",
    },
    { headers: CORS },
  );
}
