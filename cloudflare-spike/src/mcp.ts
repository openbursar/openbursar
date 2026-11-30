import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { readonlyQuery, SqlRejected } from "./sandbox";

export type Env = {
  DB: D1Database;
  OAUTH_KV: KVNamespace;
  OAUTH_PROVIDER: unknown;
  OWNER_PASSWORD?: string;
  SETUP_CODE?: string;
  TOKEN_ENC_KEY?: string;
  RESET_OWNER?: string;
  SANDBOX_PRAGMA?: string;
  ASSETS: Fetcher;
};

const text = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data) }] });

export function buildServer(env: Env) {
  const server = new McpServer({ name: "openbursar-spike", version: "0.0.1" }, {
    instructions: "Read-only access to the owner's synced finance data. Start with `overview`. NEGATIVE amount = money out. Use `query_sql` against the agent_* views for anything else.",
  });

  server.registerTool("overview", { description: "Snapshot: net worth, accounts, spending last 30 days." }, async () => {
    const [accounts, nw, spend] = await env.DB.batch([
      env.DB.prepare("select institution, name, type, current_balance, net_worth_contribution from agent_accounts where not hidden order by type, name"),
      env.DB.prepare("select date, assets, liabilities, net_worth from agent_net_worth_daily order by date desc limit 1"),
      env.DB.prepare(
        `select category, round(sum(-amount), 2) as spent, count(*) as n from agent_transactions
         where amount < 0 and not is_transfer and date >= date((select max(date) from agent_transactions), '-30 days')
         group by category order by spent desc limit 8`),
    ]);
    return text({ net_worth: nw.results[0] ?? null, accounts: accounts.results, top_spending_30d: spend.results });
  });

  server.registerTool("query_sql", {
    description: "Run one read-only SELECT against the agent_* views (agent_accounts, agent_transactions, agent_balance_history, agent_net_worth_daily, agent_holdings, agent_recurring, ...). SQLite dialect. 500 row cap.",
    inputSchema: { query: z.string().describe("A single SELECT statement, SQLite dialect, no comments") },
  }, async ({ query }) => {
    try {
      return text(await readonlyQuery(env.DB, query, 500, { pragma: env.SANDBOX_PRAGMA === "1" }));
    } catch (e) {
      if (e instanceof SqlRejected) return { isError: true, content: [{ type: "text" as const, text: `Rejected: ${e.message}` }] };
      return { isError: true, content: [{ type: "text" as const, text: `SQL error: ${(e as Error).message}` }] };
    }
  });
  return server;
}

/** Stateless MCP endpoint, called by OAuthProvider only after the bearer token is verified (ctx.props = grant props). */
export async function mcpFetch(req: Request, env: Env): Promise<Response> {
  const server = buildServer(env);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  return transport.handleRequest(req);
}
