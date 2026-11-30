// Stateless Streamable HTTP MCP endpoint, called by the OAuth provider (or by the static MCP_TOKEN path) only after
// the caller has been authenticated.
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CtxLike, D1Like } from "../lib/auth/types";
import { recordMcpUse } from "../lib/auth/store";

export const CORS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, mcp-protocol-version, mcp-session-id, last-event-id",
  "access-control-expose-headers": "mcp-session-id, www-authenticate",
};

export type McpCaller = { kind: "static" } | { kind: "oauth"; userId: string; clientId?: string; grantId?: string };

// One "last used" write per caller per minute per isolate.
const lastWrite = new Map<string, number>();
export function noteUse(db: D1Like, ctx: CtxLike, caller: McpCaller, label: string) {
  const key = caller.kind === "static" ? "static" : `${caller.grantId ?? ""}:${caller.clientId ?? ""}`;
  const minute = Math.floor(Date.now() / 60000);
  if (lastWrite.get(key) === minute) return;
  lastWrite.set(key, minute);
  ctx.waitUntil(
    recordMcpUse(db, caller.kind === "oauth" ? caller.clientId : undefined, caller.kind === "oauth" ? caller.grantId : undefined, label)
      .catch((e) => console.error("mcp_last_used not recorded:", (e as Error).message)),
  );
}

export async function serveMcp(req: Request, buildServer: () => Promise<McpServer>): Promise<Response> {
  const server = await buildServer();
  // A fresh server + transport per request: nothing is kept between calls, so any isolate can answer.
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  const res = await transport.handleRequest(req);
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS)) headers.set(k, v);
  return new Response(res.body, { status: res.status, headers });
}

export const unauthorizedJson = (msg: string) =>
  new Response(JSON.stringify({ error: msg }), { status: 401, headers: { "content-type": "application/json", ...CORS } });
