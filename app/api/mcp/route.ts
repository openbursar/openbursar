import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CORS, preflight, unauthorized, verifyBearer } from "@/lib/auth";
import { after } from "next/server";
import { buildServer } from "@/lib/mcp";
import { setSetting } from "@/lib/settings";

export const runtime = "nodejs";
export const maxDuration = 300; // `refresh` can run a full sync

async function handle(req: Request): Promise<Response> {
  const caller = await verifyBearer(req);
  if (!caller) return unauthorized();
  // Shown in Setup/Settings ("last used 3 min ago"). Throttled to one write per minute.
  if (req.method === "POST") {
    after(async () => {
      const minute = new Date(Math.floor(Date.now() / 60000) * 60000).toISOString();
      await setSetting("mcp_last_used", { at: minute, client: caller.kind === "oauth" ? caller.clientId ?? null : "static token" });
    });
  }
  // Stateless: a fresh server + transport per request (works on serverless).
  const server = await buildServer();
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  const res = await transport.handleRequest(req);
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS)) headers.set(k, v);
  return new Response(res.body, { status: res.status, headers });
}

export const GET = handle;
export const POST = handle;
export const DELETE = handle;
export const OPTIONS = preflight;
