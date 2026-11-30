import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CORS, preflight, unauthorized, verifyBearer } from "@/lib/auth";
import { buildServer } from "@/lib/mcp";

export const runtime = "nodejs";
export const maxDuration = 300; // `refresh` can run a full sync

async function handle(req: Request): Promise<Response> {
  if (!(await verifyBearer(req))) return unauthorized();
  // Stateless: a fresh server + transport per request (works on serverless).
  const server = buildServer();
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
