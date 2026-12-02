import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { readonlyQuery } from "./db";
import { ConnectionNotFoundError, recentRefresh, syncAll } from "./sync";
import * as q from "./queries";
import { localDate, prefs } from "./settings";
import { listSavedQueries, runSavedQuery, type QueryParam } from "./saved-queries";
import { getPluginRegistry, runPluginTool } from "./plugin/registry";

const INSTRUCTIONS = `Read-only access to the owner's synced bank, credit card and brokerage data.
- Start with \`overview\` for a snapshot; then drill down with the other tools.
- Sign convention everywhere: NEGATIVE amount = money out, POSITIVE = money in. Summaries also give \`spent\` and \`received\` as positive magnitudes.
- Dates are YYYY-MM-DD. Balance/holdings history only exists from the day the account was first connected (see overview.data.history_since).
- Transfers between own accounts and credit-card payments (is_transfer) are excluded from spending by default.
- Totals are in the base currency; totals leave out hidden accounts and accounts in other currencies (these are listed separately).
- Data refreshes automatically; call \`refresh\` only if the user needs up-to-the-minute data.
- For questions the tools don't cover, use \`query_sql\` against the agent_* views (SQLite dialect).`;

const SQL_SCHEMA = `SQLite dialect. Views, all named agent_<name>:
- agent_accounts(account_id, institution, name, mask, type, subtype, current_balance, available_balance, credit_limit, currency, net_worth_contribution, hidden, in_base_currency, connection_id, provider, connection_status, last_synced_at)
- agent_transactions(id, date, authorized_date, amount, currency, merchant, description, logo_url, category, category_detailed, is_transfer, pending, payment_channel, note, account_id, account, account_mask, institution)
- agent_balance_history(date, account_id, account, type, currency, current, available, net_worth_contribution)
- agent_net_worth_daily(date, assets, liabilities, net_worth)
- agent_holdings(as_of, account_id, account, institution, ticker, security, security_type, quantity, price, value, cost_basis, unrealized_gain, currency)   -- latest snapshot
- agent_holding_history(date, account_id, account, ticker, security, security_type, quantity, price, value, cost_basis)
- agent_portfolio_value_daily(date, account_id, account, value, cost_basis)
- agent_investment_transactions(id, date, type, subtype, description, ticker, security, quantity, price, amount, fees, currency, account_id, account)
- agent_recurring(id, direction, merchant, description, category, frequency, average_amount, last_amount, first_date, last_date, predicted_next_date, is_active, status, account_id, account)
- agent_categories(key, label, kind, builtin)   -- every category key an agent_transactions.category can hold; kind is spend, income or transfer
- agent_data(namespace, key, value, number, updated_at)   -- owner/plugin key-value data; number is numeric value or null
- agent_meta(schema_version, app_version, base_currency, timezone)   -- one row: contract version and household settings
amount: negative = money out. category is a category key: the built-in keys (e.g. FOOD_AND_DRINK, TRANSPORTATION, RENT_AND_UTILITIES) plus any the owner defined, all listed in agent_categories. Filter "not is_transfer" for real spending.`;

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD");
const interval = z.enum(["day", "week", "month"]);
const RO = { readOnlyHint: true, openWorldHint: false } as const;
const json = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data) }] });
const local = async (offsetDays = 0) => localDate((await prefs()).timezone, offsetDays);

export type BuildServerOptions = { /** false: `refresh` explains it is unavailable (stdio mode without OWNER_PASSPHRASE). Default true. */ refresh?: boolean };

const CORE_TOOL_COUNT = 11;

/** Total MCP tools registered by `buildServer()` for the current database and plugin registry. */
export async function mcpToolCount(): Promise<number> {
  let saved = 0;
  try {
    const queries = (await listSavedQueries()).filter((q) => q.expose_as_tool);
    saved = 1 + queries.length; // list_saved_queries + each exposed q_<slug>
  } catch {
    // table missing (migration not applied yet): built-in tools still work
  }
  const pluginTools = getPluginRegistry().plugins.reduce((n, p) => n + p.tools.length, 0);
  return CORE_TOOL_COUNT + saved + pluginTools;
}

export async function buildServer(opts: BuildServerOptions = {}) {
  const server = new McpServer({ name: "openbursar", version: "0.1.0" }, { instructions: INSTRUCTIONS });

  server.registerTool("overview", {
    title: "Financial overview",
    description: "Call first. Net worth (with 30/365-day change), accounts by type, this month's spending vs last month and the 3-month average, top categories, upcoming bills, recent large purchases, and data freshness / connection problems. Totals leave out hidden accounts and accounts in other currencies (these are listed separately).",
    inputSchema: {},
    annotations: RO,
  }, async () => json(await q.overview()));

  server.registerTool("list_accounts", {
    title: "List accounts",
    description: "All accounts with current balances, type, institution and connection status, plus asset/liability/net-worth totals. Liabilities (credit, loan) count negative in net_worth_contribution. Totals leave out hidden accounts and accounts in other currencies (these are listed separately).",
    inputSchema: { include_hidden: z.boolean().optional() },
    annotations: RO,
  }, async (a) => json(await q.listAccounts({ includeHidden: a.include_hidden })));

  server.registerTool("search_transactions", {
    title: "Search transactions",
    description: "Find transactions. All filters optional and combinable. amount < 0 is money out. `text` matches merchant, description and detailed category. `category` matches the category key (e.g. FOOD_AND_DRINK) or the provider's detailed category (e.g. FOOD_AND_DRINK_RESTAURANT). Paginate with offset/next_offset.",
    inputSchema: {
      start_date: date.optional(), end_date: date.optional(), account_id: z.string().optional(),
      category: z.string().optional(), merchant: z.string().optional(), text: z.string().optional(),
      min_amount: z.number().optional().describe("Signed; e.g. -500 with max_amount -100 finds outflows of $100-$500"),
      max_amount: z.number().optional(),
      direction: z.enum(["in", "out"]).optional(), include_pending: z.boolean().optional(),
      exclude_transfers: z.boolean().optional(),
      sort: z.enum(["date_desc", "date_asc", "amount_asc", "amount_desc"]).optional().describe("amount_asc = biggest outflows first"),
      limit: z.number().int().min(1).max(500).optional(), offset: z.number().int().min(0).optional(),
    },
    annotations: RO,
  }, async (a) => json(await q.searchTransactions(a)));

  server.registerTool("spending_summary", {
    title: "Spending summary",
    description: "Totals grouped by category, category_detailed, merchant, month, week or account over a date range. Each group has spent and received (positive magnitudes), net (signed) and a transaction count. Excludes transfers/card payments by default. Set compare_previous to also get the preceding period of equal length. Totals leave out hidden accounts and accounts in other currencies.",
    inputSchema: {
      start_date: date.optional().describe("Default: 30 days ago"), end_date: date.optional().describe("Default: today"),
      group_by: z.enum(q.GROUP_BY).default("category"),
      account_id: z.string().optional(), exclude_transfers: z.boolean().optional(), include_pending: z.boolean().optional(),
      compare_previous: z.boolean().optional(), limit: z.number().int().min(1).max(500).optional(),
    },
    annotations: RO,
  }, async (a) => {
    const opts = { ...a, start_date: a.start_date ?? (await local(-30)), end_date: a.end_date ?? (await local()) };
    const current = await q.spendingSummary(opts);
    return json(a.compare_previous ? { current, previous: await q.previousPeriod(opts) } : current);
  });

  server.registerTool("get_net_worth", {
    title: "Net worth history",
    description: "Current net worth plus a history series (last observation per day/week/month) with assets and liabilities. History starts when accounts were first connected. Totals leave out hidden accounts and accounts in other currencies (these are listed separately).",
    inputSchema: { start_date: date.optional(), end_date: date.optional(), interval: interval.optional() },
    annotations: RO,
  }, async (a) => {
    const [{ totals }, hist] = await Promise.all([q.listAccounts(), q.netWorthSeries(a)]);
    return json({ current: totals, ...hist });
  });

  server.registerTool("get_holdings", {
    title: "Investment holdings",
    description: "Latest investment positions with value, cost basis, unrealized gain and allocation %. group_by: position (default), security (combined across accounts), account, or security_type.",
    inputSchema: { group_by: z.enum(["position", "security", "account", "security_type"]).optional(), account_id: z.string().optional() },
    annotations: RO,
  }, async (a) => json(await q.holdings(a)));

  server.registerTool("get_portfolio_history", {
    title: "Portfolio value history",
    description: "Total (or per-account) investment value and cost basis over time from daily holding snapshots.",
    inputSchema: { start_date: date.optional(), end_date: date.optional(), interval: interval.optional(), account_id: z.string().optional() },
    annotations: RO,
  }, async (a) => json(await q.portfolioHistory(a)));

  server.registerTool("get_investment_activity", {
    title: "Investment activity",
    description: "Buys, sells, dividends, fees, contributions and transfers in investment accounts. amount < 0 is cash out of the account (e.g. a buy). type examples: buy, sell, cash, fee, transfer; subtype examples: dividend, contribution.",
    inputSchema: {
      start_date: date.optional(), end_date: date.optional(), type: z.string().optional(), ticker: z.string().optional(),
      account_id: z.string().optional(), limit: z.number().int().min(1).max(500).optional(),
    },
    annotations: RO,
  }, async (a) => json(await q.investmentActivity(a)));

  server.registerTool("find_recurring", {
    title: "Recurring charges and income",
    description: "Subscriptions, bills, usage-based recurring vendors and income streams with kind (\"fixed\" or \"usage\" for variable-amount recurring vendors), charge_count (count of usage charges in the latest active month, null on fixed streams), frequency, average amount (negative = outflow), next predicted date and a monthly-equivalent total. Totals leave out hidden accounts and accounts in other currencies. Excludes transfers and card-payment duplicate legs, marks streams inactive after 1 missed period or 30 days (whichever is longer), merges subscriptions split across accounts, cleans blank/ACH merchant names, and reflects owner category overrides.",
    inputSchema: { direction: z.enum(["outflow", "inflow"]).optional(), active_only: z.boolean().optional() },
    annotations: RO,
  }, async (a) => json(await q.recurring(a)));

  server.registerTool("refresh", {
    title: "Sync now",
    description: "Sync the latest data the banks have already provided (transactions, balances, holdings). Use only when the user needs up-to-the-minute data; data also syncs automatically via webhooks and daily. Limited to once every 5 minutes.",
    inputSchema: { connection_id: z.string().min(1).max(64).optional().describe("Sync one connection (from list_accounts); default all") },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  }, async (a) => {
    if (opts.refresh === false) {
      return { isError: true, ...json({ status: "unavailable", message: "refresh is disabled in this local stdio session because OWNER_PASSPHRASE is not set (provider credentials cannot be decrypted without it). Set OWNER_PASSPHRASE (or OWNER_PASSPHRASE_FILE) in the MCP server's environment, or let the running OpenBursar server sync." }) };
    }
    const recent = await recentRefresh();
    if (recent) return json({ status: "cooldown", message: "A sync ran in the last 5 minutes; data is already current.", last_refresh: recent.started_at });
    // Plain sync only. Plaid's /transactions/refresh (forcing banks to re-poll) is billed per call,
    // so it is never triggered by agents.
    try {
      const results = await syncAll("refresh", { connectionId: a.connection_id });
      return json({ status: "ok", results });
    } catch (e) {
      if (e instanceof ConnectionNotFoundError) {
        return { isError: true, content: [{ type: "text" as const, text: e.message }] };
      }
      throw e;
    }
  });

  server.registerTool("query_sql", {
    title: "Read-only SQL",
    description: `Run one read-only SELECT against the agent_* views for anything the other tools don't cover. Max 500 rows, 5s timeout.\n${SQL_SCHEMA}`,
    inputSchema: { sql: z.string().min(1).max(10_000) },
    annotations: RO,
  }, async (a) => {
    try {
      return json(await readonlyQuery(a.sql));
    } catch (e) {
      return { isError: true, content: [{ type: "text" as const, text: `SQL error: ${(e as Error).message}` }] };
    }
  });

  await registerSavedQueries(server);
  registerPluginTools(server);
  return server;
}

const paramSchema = (p: QueryParam) => {
  let t: z.ZodType = p.type === "number" ? z.number() : p.type === "date" ? date : z.string().max(500);
  const hint = p.description || p.default == null ? "" : ` (default: ${String(p.default).replace(/_/g, " ")})`;
  t = t.describe(`${p.description ?? p.name}${hint}`);
  return p.required && p.default == null ? t : t.optional();
};

/** Saved queries (owner-defined, read-only SQL) become tools q_<slug>; list_saved_queries describes them. */
async function registerSavedQueries(server: McpServer) {
  let queries: Awaited<ReturnType<typeof listSavedQueries>> = [];
  try {
    queries = (await listSavedQueries()).filter((q) => q.expose_as_tool);
  } catch {
    return; // table missing (migration not applied yet): built-in tools still work
  }
  server.registerTool("list_saved_queries", {
    title: "List saved queries",
    description: "The owner's saved, parameterized read-only queries that are exposed as tools (named q_<slug>), with their parameters and SQL. Call a q_ tool to run one; adapt the SQL with query_sql for variations.",
    inputSchema: {},
    annotations: RO,
  }, async () => json({
    queries: queries.map((q) => ({ tool: `q_${q.slug}`, title: q.title, description: q.description, params: q.params, sql: q.sql, show_on_dashboard: q.show_on_dashboard })),
  }));
  for (const q of queries) {
    try {
      server.registerTool(`q_${q.slug}`, {
        title: q.title,
        description: `${q.description || q.title} (Saved query; read-only, max 500 rows.)`,
        inputSchema: Object.fromEntries(q.params.map((p) => [p.name, paramSchema(p)])),
        annotations: RO,
      }, async (args: Record<string, unknown>) => {
        try {
          return json(await runSavedQuery(q, args));
        } catch (e) {
          return { isError: true, content: [{ type: "text" as const, text: `Query error: ${(e as Error).message}` }] };
        }
      });
    } catch (e) {
      console.error(`saved query ${q.slug} not registered:`, (e as Error).message);
    }
  }
}

/** Code-plugin tools (plugins/<id>/, lib/plugin/): x_<plugin id>_<name>. They may call third-party APIs, hence openWorldHint. */
function registerPluginTools(server: McpServer) {
  for (const p of getPluginRegistry().plugins) {
    for (const t of p.tools) {
      try {
        server.registerTool(t.name, {
          title: t.title,
          description: `${t.description} (Plugin ${p.id} ${p.version}.)`,
          inputSchema: Object.fromEntries(t.params.map((d) => [d.name, paramSchema(d)])),
          annotations: { readOnlyHint: true, openWorldHint: true },
        }, async (args: Record<string, unknown>) => {
          try {
            return { content: [{ type: "text" as const, text: await runPluginTool(t, args) }] };
          } catch (e) {
            return { isError: true, content: [{ type: "text" as const, text: `Plugin tool error: ${(e as Error).message}` }] };
          }
        });
      } catch (e) {
        console.error(`plugin tool ${t.name} not registered:`, (e as Error).message);
      }
    }
  }
}
