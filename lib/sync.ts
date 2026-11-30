import type { AccountBase as PlaidAccount, Transaction } from "plaid/legacy";

// Only the fields we read; works for both AccountBase and InvestmentAccount.
type AccountBase = Pick<PlaidAccount, "account_id" | "name" | "official_name" | "mask" | "type" | "subtype" | "balances">;
import { db } from "./db";
import { decrypt } from "./crypto";
import { plaid, plaidErrorCode, plaidErrorMessage } from "./plaid";

type Item = { id: string; plaid_item_id: string; access_token_enc: string; tx_cursor: string | null; institution_name: string | null };

export type ItemSummary = {
  item: string;
  institution: string | null;
  skipped?: string;
  transactions?: { added: number; modified: number; removed: number };
  balances?: number;
  holdings?: number;
  investment_transactions?: number;
  recurring?: number;
  errors: string[];
};

const today = () => new Date().toISOString().slice(0, 10);
const daysAgo = (n: number) => new Date(Date.now() - n * 86400_000).toISOString().slice(0, 10);
const neg = (v: number | null | undefined) => (v == null ? null : -v);

// Errors that just mean "this item doesn't have that product" - not worth surfacing.
const BENIGN = new Set(["PRODUCTS_NOT_SUPPORTED", "PRODUCT_NOT_ENABLED", "NO_INVESTMENT_ACCOUNTS", "NO_INVESTMENT_AUTH_ACCOUNTS", "INVALID_PRODUCT", "PRODUCT_NOT_READY", "ADDITIONAL_CONSENT_REQUIRED"]);
const LOGIN_ERRORS = new Set(["ITEM_LOGIN_REQUIRED", "PENDING_EXPIRATION", "ACCESS_NOT_GRANTED", "ITEM_LOCKED"]);

async function upsertAccounts(itemId: string, accounts: AccountBase[]) {
  if (!accounts.length) return;
  const sql = db();
  const rows = accounts.map((a) => ({
    id: a.account_id, item_id: itemId, name: a.name, official_name: a.official_name ?? null, mask: a.mask ?? null,
    type: a.type, subtype: a.subtype ?? null,
    currency: a.balances.iso_currency_code ?? a.balances.unofficial_currency_code ?? null,
    current_balance: a.balances.current ?? null, available_balance: a.balances.available ?? null,
    credit_limit: a.balances.limit ?? null, balance_updated_at: new Date(),
  }));
  await sql`
    insert into fin.accounts ${sql(rows)}
    on conflict (id) do update set name = excluded.name, official_name = excluded.official_name, mask = excluded.mask,
      type = excluded.type, subtype = excluded.subtype, currency = excluded.currency,
      current_balance = excluded.current_balance, available_balance = excluded.available_balance,
      credit_limit = excluded.credit_limit, balance_updated_at = excluded.balance_updated_at`;
}

async function snapshotBalances(accounts: AccountBase[]) {
  if (!accounts.length) return 0;
  const sql = db();
  const d = today();
  const rows = accounts.map((a) => ({
    account_id: a.account_id, date: d, current: a.balances.current ?? null,
    available: a.balances.available ?? null, credit_limit: a.balances.limit ?? null,
  }));
  await sql`
    insert into fin.balance_snapshots ${sql(rows)}
    on conflict (account_id, date) do update set current = excluded.current, available = excluded.available,
      credit_limit = excluded.credit_limit`;
  return rows.length;
}

const txRow = (t: Transaction) => ({
  id: t.transaction_id, account_id: t.account_id, date: t.date, authorized_date: t.authorized_date ?? null,
  amount: -t.amount, currency: t.iso_currency_code ?? t.unofficial_currency_code ?? null,
  name: t.name, merchant_name: t.merchant_name ?? null, logo_url: t.logo_url ?? null,
  category: t.personal_finance_category?.primary ?? null, category_detailed: t.personal_finance_category?.detailed ?? null,
  pending: t.pending, payment_channel: t.payment_channel ?? null, website: t.website ?? null, updated_at: new Date(),
});

async function syncTransactions(item: Item, accessToken: string) {
  const sql = db();
  const startCursor = item.tx_cursor ?? undefined;
  for (let attempt = 0; attempt < 3; attempt++) {
    let cursor = startCursor;
    const added: Transaction[] = [], modified: Transaction[] = [], removed: string[] = [];
    let accounts: AccountBase[] = [];
    try {
      let hasMore = true;
      while (hasMore) {
        const { data } = await plaid().transactionsSync({ access_token: accessToken, cursor, count: 500 });
        added.push(...data.added);
        modified.push(...data.modified);
        removed.push(...data.removed.map((r) => r.transaction_id));
        accounts = data.accounts;
        hasMore = data.has_more;
        cursor = data.next_cursor;
      }
    } catch (e) {
      if (plaidErrorCode(e) === "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION") continue;
      throw e;
    }
    // Accounts must exist before transactions reference them.
    await upsertAccounts(item.id, accounts);
    const rows = [...added, ...modified].map(txRow);
    await sql.begin(async (tx) => {
      for (let i = 0; i < rows.length; i += 500) {
        await tx`
          insert into fin.transactions ${tx(rows.slice(i, i + 500))}
          on conflict (id) do update set account_id = excluded.account_id, date = excluded.date,
            authorized_date = excluded.authorized_date, amount = excluded.amount, currency = excluded.currency,
            name = excluded.name, merchant_name = excluded.merchant_name, category = excluded.category,
            category_detailed = excluded.category_detailed, pending = excluded.pending,
            payment_channel = excluded.payment_channel, website = excluded.website, logo_url = excluded.logo_url,
            updated_at = excluded.updated_at`;
      }
      if (removed.length) await tx`delete from fin.transactions where id in ${tx(removed)}`;
      await tx`update fin.items set tx_cursor = ${cursor ?? null} where id = ${item.id}`;
    });
    return { added: added.length, modified: modified.length, removed: removed.length };
  }
  throw new Error("transactions/sync kept changing during pagination; try again later");
}

async function syncHoldings(item: Item, accessToken: string) {
  const sql = db();
  const { data } = await plaid().investmentsHoldingsGet({ access_token: accessToken });
  await upsertAccounts(item.id, data.accounts);
  if (data.securities.length) {
    const secs = data.securities.map((s) => ({
      id: s.security_id, ticker: s.ticker_symbol ?? null, name: s.name ?? null, type: s.type ?? null,
      isin: s.isin ?? null, cusip: s.cusip ?? null, close_price: s.close_price ?? null,
      close_price_as_of: s.close_price_as_of ?? null, currency: s.iso_currency_code ?? s.unofficial_currency_code ?? null,
      updated_at: new Date(),
    }));
    await sql`
      insert into fin.securities ${sql(secs)}
      on conflict (id) do update set ticker = excluded.ticker, name = excluded.name, type = excluded.type,
        isin = excluded.isin, cusip = excluded.cusip, close_price = excluded.close_price,
        close_price_as_of = excluded.close_price_as_of, currency = excluded.currency, updated_at = excluded.updated_at`;
  }
  const d = today();
  const accountIds = data.accounts.filter((a) => a.type === "investment").map((a) => a.account_id);
  const rows = data.holdings.map((h) => ({
    account_id: h.account_id, security_id: h.security_id, date: d, quantity: h.quantity,
    price: h.institution_price, value: h.institution_value, cost_basis: h.cost_basis ?? null,
    currency: h.iso_currency_code ?? h.unofficial_currency_code ?? null,
  }));
  await sql.begin(async (tx) => {
    // Replace today's snapshot so positions sold today disappear.
    if (accountIds.length) await tx`delete from fin.holding_snapshots where date = ${d} and account_id in ${tx(accountIds)}`;
    if (rows.length) await tx`insert into fin.holding_snapshots ${tx(rows)} on conflict do nothing`;
  });
  return rows.length;
}

async function syncInvestmentTransactions(item: Item, accessToken: string) {
  const sql = db();
  const [{ n }] = await sql<{ n: number }[]>`
    select count(*)::int as n from fin.investment_transactions t join fin.accounts a on a.id = t.account_id
    where a.item_id = ${item.id}`;
  const start = daysAgo(n === 0 ? 730 : 30);
  let offset = 0, total = Infinity, count = 0;
  while (offset < total) {
    const { data } = await plaid().investmentsTransactionsGet({
      access_token: accessToken, start_date: start, end_date: today(), options: { count: 500, offset },
    });
    total = data.total_investment_transactions;
    if (data.securities.length) {
      const secs = data.securities.map((s) => ({
        id: s.security_id, ticker: s.ticker_symbol ?? null, name: s.name ?? null, type: s.type ?? null,
        isin: s.isin ?? null, cusip: s.cusip ?? null, close_price: s.close_price ?? null,
        close_price_as_of: s.close_price_as_of ?? null, currency: s.iso_currency_code ?? null, updated_at: new Date(),
      }));
      await sql`insert into fin.securities ${sql(secs)} on conflict (id) do nothing`;
    }
    await upsertAccounts(item.id, data.accounts);
    const rows = data.investment_transactions.map((t) => ({
      id: t.investment_transaction_id, account_id: t.account_id, security_id: t.security_id ?? null, date: t.date,
      name: t.name, type: t.type, subtype: t.subtype, quantity: t.quantity, price: t.price,
      amount: neg(t.amount), fees: t.fees ?? null, currency: t.iso_currency_code ?? t.unofficial_currency_code ?? null,
    }));
    if (rows.length) {
      await sql`
        insert into fin.investment_transactions ${sql(rows)}
        on conflict (id) do update set security_id = excluded.security_id, date = excluded.date, name = excluded.name,
          type = excluded.type, subtype = excluded.subtype, quantity = excluded.quantity, price = excluded.price,
          amount = excluded.amount, fees = excluded.fees, currency = excluded.currency`;
    }
    count += rows.length;
    offset += data.investment_transactions.length;
    if (!data.investment_transactions.length) break;
  }
  return count;
}

async function syncRecurring(item: Item, accessToken: string) {
  const sql = db();
  const { data } = await plaid().transactionsRecurringGet({ access_token: accessToken });
  const map = (s: (typeof data.outflow_streams)[number], direction: "outflow" | "inflow") => {
    const sign = direction === "outflow" ? -1 : 1; // Plaid stream amounts: outflows positive
    const amt = (v?: number | null) => (v == null ? null : sign * Math.abs(v));
    return {
      id: s.stream_id, item_id: item.id, account_id: s.account_id, direction, description: s.description,
      merchant_name: s.merchant_name ?? null, category: s.personal_finance_category?.primary ?? null,
      frequency: s.frequency, average_amount: amt(s.average_amount?.amount), last_amount: amt(s.last_amount?.amount),
      first_date: s.first_date ?? null, last_date: s.last_date ?? null, predicted_next_date: s.predicted_next_date ?? null,
      is_active: s.is_active, status: s.status, updated_at: new Date(),
    };
  };
  const rows = [...data.outflow_streams.map((s) => map(s, "outflow")), ...data.inflow_streams.map((s) => map(s, "inflow"))];
  await sql.begin(async (tx) => {
    await tx`delete from fin.recurring_streams where item_id = ${item.id}`;
    if (rows.length) await tx`insert into fin.recurring_streams ${tx(rows)}`;
  });
  return rows.length;
}

/**
 * Sync one item. Each product is attempted independently so one failure doesn't block the rest.
 *
 * Concurrency: a lease (random id + expiry) keeps webhook/cron/refresh from syncing the same item at
 * once (cursor races). A caller that finds the lease taken records `sync_requested_at`; the holder
 * re-runs before releasing if a request arrived after it started, so no webhook is ever lost.
 */
export async function syncItem(itemId: string, opts: { holdings?: boolean; recurring?: boolean } = {}): Promise<ItemSummary> {
  const sql = db();
  const lease = crypto.randomUUID();
  const [got] = await sql<{ id: string }[]>`
    update fin.items set sync_lease = ${lease}, sync_lease_until = now() + interval '5 minutes'
    where id = ${itemId} and (sync_lease_until is null or sync_lease_until < now())
    returning id`;
  if (!got) {
    await sql`update fin.items set sync_requested_at = now() where id = ${itemId}`;
    return { item: itemId, institution: null, skipped: "sync in progress; queued a follow-up run", errors: [] };
  }

  let summary: ItemSummary | undefined;
  try {
    for (let pass = 0; pass < 3; pass++) {
      const [{ started }] = await sql<{ started: Date }[]>`select now() as started`;
      summary = await syncItemOnce(itemId, opts);
      const [again] = await sql`
        update fin.items set sync_requested_at = null, sync_lease_until = now() + interval '5 minutes'
        where id = ${itemId} and sync_lease = ${lease} and sync_requested_at >= ${started}
        returning id`;
      if (!again) break;
    }
  } finally {
    // Release only if the lease is still ours (it may have expired and been taken).
    await sql`update fin.items set sync_lease = null, sync_lease_until = null where id = ${itemId} and sync_lease = ${lease}`;
  }
  return summary!;
}

async function syncItemOnce(itemId: string, opts: { holdings?: boolean; recurring?: boolean }): Promise<ItemSummary> {
  const sql = db();
  const [item] = await sql<Item[]>`
    select id, plaid_item_id, access_token_enc, tx_cursor, institution_name from fin.items where id = ${itemId}`;
  if (!item) return { item: itemId, institution: null, skipped: "connection not found", errors: [] };

  const s: ItemSummary = { item: item.id, institution: item.institution_name, errors: [] };
  const token = decrypt(item.access_token_enc);
  let loginError: string | null = null;

  const attempt = async <T>(label: string, fn: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await fn();
    } catch (e) {
      const code = plaidErrorCode(e);
      if (code && BENIGN.has(code)) return undefined;
      if (code && LOGIN_ERRORS.has(code)) loginError = plaidErrorMessage(e);
      s.errors.push(`${label}: ${plaidErrorMessage(e)}`);
      return undefined;
    }
  };

  s.transactions = await attempt("transactions", () => syncTransactions(item, token));
  const accounts = await attempt("balances", async () => (await plaid().accountsGet({ access_token: token })).data.accounts);
  if (accounts) {
    await upsertAccounts(item.id, accounts);
    s.balances = await snapshotBalances(accounts);
  }
  if (opts.holdings !== false && accounts?.some((a) => a.type === "investment")) {
    s.holdings = await attempt("holdings", () => syncHoldings(item, token));
    s.investment_transactions = await attempt("investment_transactions", () => syncInvestmentTransactions(item, token));
  }
  if (opts.recurring) s.recurring = await attempt("recurring", () => syncRecurring(item, token));

  await sql`
    update fin.items set last_synced_at = now(),
      status = ${loginError ? "login_required" : "ok"}, error = ${s.errors.join("\n") || null}
    where id = ${item.id}`;
  return s;
}

/**
 * Disconnect: revoke the item at Plaid (stops billing), then delete local data unless keepHistory.
 * With keepHistory the item row is kept (token wiped, status 'disconnected') so history stays queryable.
 */
export async function removeConnection(itemId: string, opts: { keepHistory?: boolean } = {}) {
  const sql = db();
  const [item] = await sql<{ access_token_enc: string }[]>`select access_token_enc from fin.items where id = ${itemId}`;
  if (!item) return { removed: false, reason: "not found" };
  let plaidError: string | null = null;
  if (item.access_token_enc) {
    try {
      await plaid().itemRemove({ access_token: decrypt(item.access_token_enc) });
    } catch (e) {
      // Already-removed/invalid items are fine; anything else is reported but we still disconnect locally.
      const code = plaidErrorCode(e);
      if (code !== "ITEM_NOT_FOUND" && code !== "INVALID_ACCESS_TOKEN") plaidError = plaidErrorMessage(e);
    }
  }
  if (opts.keepHistory) {
    await sql`update fin.items set access_token_enc = '', tx_cursor = null, status = 'disconnected', error = null where id = ${itemId}`;
  } else {
    await sql`delete from fin.items where id = ${itemId}`;
  }
  return { removed: true, plaid_error: plaidError };
}

/** Sync every item (or one) and log a sync_runs row. */
export async function syncAll(kind: "cron" | "webhook" | "refresh" | "link", opts: { itemId?: string; recurring?: boolean } = {}) {
  const sql = db();
  const items = opts.itemId
    ? await sql<{ id: string }[]>`select id from fin.items where id = ${opts.itemId}`
    : await sql<{ id: string }[]>`select id from fin.items where status <> 'disconnected' order by created_at`;
  const [run] = await sql<{ id: number }[]>`
    insert into fin.sync_runs (kind, item_id) values (${kind}, ${opts.itemId ?? null}) returning id`;
  const results: ItemSummary[] = [];
  for (const it of items) {
    try {
      results.push(await syncItem(it.id, { recurring: opts.recurring }));
    } catch (e) {
      results.push({ item: it.id, institution: null, errors: [String((e as Error).message ?? e)] });
    }
  }
  const ok = results.every((r) => r.errors.length === 0);
  await sql`update fin.sync_runs set finished_at = now(), ok = ${ok}, summary = ${sql.json(results)} where id = ${run.id}`;
  return results;
}
