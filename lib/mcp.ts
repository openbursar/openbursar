import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { db, readonlyQuery } from "./db";
import { decrypt } from "./crypto";
import { plaid } from "./plaid";
import { syncAll } from "./sync";
import * as q from "./queries";

const INSTRUCTIONS = `Read-only access to the owner's synced bank, credit card and brokerage data (via Plaid).
- Start with \`overview\` for a snapshot; then drill down with the other tools.
- Sign convention everywhere: NEGATIVE amount = money out, POSITIVE = money in. Summaries also give \`spent\` and \`received\` as positive magnitudes.
- Dates are YYYY-MM-DD. Balance/holdings history only exists from the day the account was first connected (see overview.data.history_since).
- Transfers between own accounts and credit-card payments are excluded from spending by default.
- Data refreshes automatically; call \`refresh\` only if the user needs up-to-the-minute data.
- For questions the tools don't cover, use \`query_sql\` against the agent.* views.`;

const SQL_SCHEMA = `Views (schema "agent", search_path is set so you can omit the prefix):
- accounts(account_id, institution, name, mask, type, subtype, current_balance, available_balance, credit_limit, currency, net_worth_contribution, hidden, item_id, connection_status, last_synced_at)
- transactions(id, date, authorized_date, amount, currency, merchant, description, logo_url, category, category_detailed, pending, payment_channel, account_id, account, account_mask, institution)
- balance_history(date, account_id, account, type, current, available, net_worth_contribution)
- net_worth_daily(date, assets, liabilities, net_worth)
- holdings(as_of, account_id, account, institution, ticker, security, security_type, quantity, price, value, cost_basis, unrealized_gain, currency)   -- latest snapshot
- holding_history(date, account_id, account, ticker, security, security_type, quantity, price, value, cost_basis)
- portfolio_value_daily(date, account_id, account, value, cost_basis)
- investment_transactions(id, date, type, subtype, description, ticker, security, quantity, price, amount, fees, currency, account_id, account)
- recurring(id, direction, merchant, description, category, frequency, average_amount, last_amount, first_date, last_date, predicted_next_date, is_active, status, account_id, account)
amount: negative = money out. category = Plaid personal_finance_category primary (e.g. FOOD_AND_DRINK, TRANSPORTATION, TRANSFER_OUT).`;

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD");
const interval = z.enum(["day", "week", "month"]);
const RO = { readOnlyHint: true, openWorldHint: false } as const;
const json = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data) }] });
const defaultStart = (days: number) => new Date(Date.now() - days * 86400_000).toISOString().slice(0, 10);
const today = () => new Date().toISOString().slice(0, 10);

export function buildServer() {
  const server = new McpServer({ name: "open-ledger", version: "0.1.0" }, { instructions: INSTRUCTIONS });

  server.registerTool("overview", {
    title: "Financial overview",
    description: "Call first. Net worth (with 30/365-day change), accounts by type, this month's spending vs last month and the 3-month average, top categories, upcoming bills, recent large purchases, and data freshness / connection problems.",
    inputSchema: {},
    annotations: RO,
  }, async () => json(await q.overview()));

  server.registerTool("list_accounts", {
    title: "List accounts",
    description: "All accounts with current balances, type, institution and connection status, plus asset/liability/net-worth totals. Liabilities (credit, loan) count negative in net_worth_contribution.",
    inputSchema: { include_hidden: z.boolean().optional() },
    annotations: RO,
  }, async (a) => json(await q.listAccounts({ includeHidden: a.include_hidden })));

  server.registerTool("search_transactions", {
    title: "Search transactions",
    description: "Find transactions. All filters optional and combinable. amount < 0 is money out. `text` matches merchant, description and detailed category. `category` matches the Plaid category (e.g. FOOD_AND_DRINK or FOOD_AND_DRINK_RESTAURANT). Paginate with offset/next_offset.",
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
    description: "Totals grouped by category, category_detailed, merchant, month, week or account over a date range. Each group has spent and received (positive magnitudes), net (signed) and a transaction count. Excludes transfers/card payments by default. Set compare_previous to also get the preceding period of equal length.",
    inputSchema: {
      start_date: date.optional().describe("Default: 30 days ago"), end_date: date.optional().describe("Default: today"),
      group_by: z.enum(q.GROUP_BY).default("category"),
      account_id: z.string().optional(), exclude_transfers: z.boolean().optional(), include_pending: z.boolean().optional(),
      compare_previous: z.boolean().optional(), limit: z.number().int().min(1).max(500).optional(),
    },
    annotations: RO,
  }, async (a) => {
    const opts = { ...a, start_date: a.start_date ?? defaultStart(30), end_date: a.end_date ?? today() };
    const current = await q.spendingSummary(opts);
    return json(a.compare_previous ? { current, previous: await q.previousPeriod(opts) } : current);
  });

  server.registerTool("get_net_worth", {
    title: "Net worth history",
    description: "Current net worth plus a history series (last observation per day/week/month) with assets and liabilities. History starts when accounts were first connected.",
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
    description: "Subscriptions, bills and income streams detected by Plaid, with frequency, average amount (negative = outflow), next predicted date and a monthly-equivalent total.",
    inputSchema: { direction: z.enum(["outflow", "inflow"]).optional(), active_only: z.boolean().optional() },
    annotations: RO,
  }, async (a) => json(await q.recurring(a)));

  server.registerTool("refresh", {
    title: "Force data refresh",
    description: "Pull the latest data from the banks now (transactions, balances, holdings). Use only when the user needs up-to-the-minute data; data also refreshes automatically. Limited to once every 5 minutes. New transactions can take a few minutes to arrive after this returns.",
    inputSchema: { item_id: z.string().uuid().optional().describe("Refresh one connection; default all") },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  }, async (a) => {
    const sql = db();
    const [recent] = await sql`
      select started_at from fin.sync_runs where kind = 'refresh' and started_at > now() - interval '5 minutes'
      order by started_at desc limit 1`;
    if (recent) return json({ status: "cooldown", message: "A refresh ran in the last 5 minutes; data is already fresh.", last_refresh: recent.started_at });
    const items = a.item_id
      ? await sql`select id, access_token_enc from fin.items where id = ${a.item_id}`
      : await sql`select id, access_token_enc from fin.items`;
    // Ask Plaid to re-poll institutions; results arrive via webhook (and the sync below picks up anything ready).
    await Promise.all(items.map((it) => plaid().transactionsRefresh({ access_token: decrypt(String(it.access_token_enc)) }).catch(() => null)));
    const results = await syncAll("refresh", { itemId: a.item_id, recurring: true });
    return json({ status: "ok", results });
  });

  server.registerTool("query_sql", {
    title: "Read-only SQL",
    description: `Run one read-only SELECT against the agent views for anything the other tools don't cover. Max 500 rows, 5s timeout.\n${SQL_SCHEMA}`,
    inputSchema: { sql: z.string().min(1).max(10_000) },
    annotations: RO,
  }, async (a) => {
    try {
      return json(await readonlyQuery(a.sql));
    } catch (e) {
      return { isError: true, content: [{ type: "text" as const, text: `SQL error: ${(e as Error).message}` }] };
    }
  });

  return server;
}
