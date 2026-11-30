// Sync core: the only code that writes provider data. Providers return a normalized SyncBatch;
// this module maps external ids to internal ones and applies the batch transactionally.
import { db } from "./db";
import { decrypt, encrypt } from "./crypto";
import { getProvider, providerCtx, ProviderError, type Connected, type SyncBatch, type SyncReason } from "./providers";

type Sql = ReturnType<typeof db>;
type Conn = { id: string; provider: string; external_id: string; secret_enc: string | null; cursor: unknown; institution_name: string | null };

export type SyncSummary = {
  connection: string;
  provider?: string;
  institution: string | null;
  skipped?: string;
  accounts?: number;
  transactions?: { upserted: number; removed: number };
  holdings?: number;
  investment_transactions?: number;
  recurring?: number;
  errors: string[];
};

/** Keep the last row per key (live values override backfill for the same day). */
const dedupe = <T>(xs: T[], key: (x: T) => string) => [...new Map(xs.map((x) => [key(x), x])).values()];
const chunks = <T>(xs: T[], n = 500) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

// ---------- connections ----------

export async function createConnection(providerId: string, c: Connected): Promise<string> {
  const [row] = await db()`
    insert into fin.connections (provider, external_id, institution_name, secret_enc, expires_at)
    values (${providerId}, ${c.externalId}, ${c.institution ?? null}, ${c.secret ? encrypt(c.secret) : null}, ${c.expiresAt ?? null})
    on conflict (provider, external_id) do update set
      secret_enc = excluded.secret_enc, institution_name = coalesce(excluded.institution_name, fin.connections.institution_name),
      status = 'ok', error = null
    returning id`;
  return String(row.id);
}

async function loadConn(sql: Sql, id: string): Promise<Conn | undefined> {
  const [c] = await sql<Conn[]>`select id, provider, external_id, secret_enc, cursor, institution_name from fin.connections where id = ${id}`;
  return c;
}
const ref = (c: Conn) => ({ externalId: c.external_id, secret: c.secret_enc ? decrypt(c.secret_enc) : null, cursor: c.cursor });

/** Disconnect: revoke at the provider (e.g. Plaid /item/remove stops billing), then delete or keep history. */
export async function disconnectConnection(id: string, opts: { keepHistory?: boolean } = {}) {
  const sql = db();
  const c = await loadConn(sql, id);
  if (!c) return { removed: false, reason: "not found" };
  const p = getProvider(c.provider);
  let providerError: string | null = null;
  if (p.disconnect) {
    try {
      await p.disconnect(await providerCtx(p), ref(c));
    } catch (e) {
      providerError = (e as Error).message;
    }
  }
  if (opts.keepHistory) {
    await sql`update fin.connections set secret_enc = null, cursor = null, status = 'disconnected', error = null where id = ${id}`;
  } else {
    await sql`delete from fin.connections where id = ${id}`;
  }
  return { removed: true, provider_error: providerError };
}

// ---------- sync ----------

/**
 * Sync one connection. A lease (random id + expiry) prevents concurrent syncs of the same connection.
 * A caller that finds the lease taken records sync_requested_at; the holder re-runs before releasing
 * if a request arrived after it started, so webhooks are never lost.
 */
export async function syncConnection(id: string, reason: SyncReason): Promise<SyncSummary> {
  const sql = db();
  const lease = crypto.randomUUID();
  const [got] = await sql`
    update fin.connections set sync_lease = ${lease}, sync_lease_until = now() + interval '5 minutes'
    where id = ${id} and status <> 'disconnected' and (sync_lease_until is null or sync_lease_until < now())
    returning id`;
  if (!got) {
    await sql`update fin.connections set sync_requested_at = now() where id = ${id}`;
    return { connection: id, institution: null, skipped: "sync in progress; queued a follow-up run", errors: [] };
  }
  let summary: SyncSummary | undefined;
  try {
    for (let pass = 0; pass < 3; pass++) {
      const [{ started }] = await sql<{ started: Date }[]>`select now() as started`;
      summary = await syncOnce(sql, id, reason);
      // Out of passes: leave any newer request recorded rather than clearing it without running it.
      if (pass === 2) break;
      const [again] = await sql`
        update fin.connections set sync_requested_at = null, sync_lease_until = now() + interval '5 minutes'
        where id = ${id} and sync_lease = ${lease} and sync_requested_at >= ${started} returning id`;
      if (!again) break;
    }
  } finally {
    await sql`update fin.connections set sync_lease = null, sync_lease_until = null where id = ${id} and sync_lease = ${lease}`;
  }
  return summary!;
}

async function syncOnce(sql: Sql, id: string, reason: SyncReason): Promise<SyncSummary> {
  const c = await loadConn(sql, id);
  if (!c) return { connection: id, institution: null, skipped: "not found", errors: [] };
  const s: SyncSummary = { connection: id, provider: c.provider, institution: c.institution_name, errors: [] };
  try {
    const p = getProvider(c.provider);
    const ctx = await providerCtx(p, reason);
    const batch = await p.sync(ctx, ref(c));
    const { warnings: ruleWarnings, ...applied } = await applyBatch(sql, c, batch, ctx.today);
    Object.assign(s, applied);
    s.errors.push(...(batch.warnings ?? []), ...(ruleWarnings ?? []));
    await sql`
      update fin.connections set last_synced_at = now(),
        status = ${batch.status === "needs_reauth" ? "needs_reauth" : "ok"}, error = ${s.errors.join("\n") || null}
      where id = ${id}`;
  } catch (e) {
    const pe = e instanceof ProviderError ? e : null;
    s.errors.push(pe?.hint ?? (e as Error).message);
    await sql`
      update fin.connections set status = ${pe?.needsReauth ? "needs_reauth" : "error"}, error = ${s.errors.join("\n")}
      where id = ${id}`;
  }
  return s;
}

/** Apply a provider batch in one transaction: accounts, transactions, snapshots, holdings, cursor. */
async function applyBatch(sql: Sql, c: Conn, b: SyncBatch, today: string) {
  return sql.begin(async (tx) => {
    const out: Partial<SyncSummary> & { warnings?: string[] } = {};

    // Accounts (never deleted by sync; an account that disappears keeps its history).
    if (b.accounts.length) {
      await tx`
        insert into fin.accounts ${tx(b.accounts.map((a) => ({
          connection_id: c.id, external_id: a.externalId, name: a.name, official_name: a.officialName ?? null, mask: a.mask ?? null,
          type: a.type, subtype: a.subtype ?? null, currency: a.currency ?? null, current_balance: a.current ?? null,
          available_balance: a.available ?? null, credit_limit: a.limit ?? null, balance_updated_at: new Date(),
          raw: a.raw === undefined ? null : tx.json(a.raw as never),
        })))}
        on conflict (connection_id, external_id) do update set name = excluded.name, official_name = excluded.official_name,
          mask = excluded.mask, type = excluded.type, subtype = excluded.subtype, currency = excluded.currency,
          current_balance = excluded.current_balance, available_balance = excluded.available_balance,
          credit_limit = excluded.credit_limit, balance_updated_at = excluded.balance_updated_at, raw = excluded.raw`;
    }
    const acctRows = await tx<{ id: string; external_id: string }[]>`select id, external_id from fin.accounts where connection_id = ${c.id}`;
    const acct = new Map(acctRows.map((r) => [r.external_id, r.id]));
    const aid = (ext: string) => acct.get(ext);
    out.accounts = b.accounts.length;

    // Balance snapshot for today, plus optional backfill.
    const snaps = [
      ...(b.balanceHistory ?? []).map((h) => ({ account_id: aid(h.accountExternalId), date: h.date, current: h.current, available: h.available ?? null, credit_limit: null })),
      ...b.accounts.map((a) => ({ account_id: aid(a.externalId), date: today, current: a.current ?? null, available: a.available ?? null, credit_limit: a.limit ?? null })),
    ].filter((r) => r.account_id);
    for (const part of chunks(dedupe(snaps, (r) => `${r.account_id}|${r.date}`), 1000)) {
      await tx`
        insert into fin.balance_snapshots ${tx(part)}
        on conflict (account_id, date) do update set current = excluded.current, available = excluded.available,
          credit_limit = coalesce(excluded.credit_limit, fin.balance_snapshots.credit_limit)`;
    }

    // Transactions.
    if (b.transactions) {
      const rows = dedupe(b.transactions.upsert, (t) => t.externalId).filter((t) => aid(t.accountExternalId)).map((t) => ({
        connection_id: c.id, external_id: t.externalId, account_id: aid(t.accountExternalId)!, date: t.date,
        authorized_date: t.authorizedDate ?? null, amount: t.amount, currency: t.currency ?? null, description: t.description,
        merchant: t.merchant ?? null, logo_url: t.logoUrl ?? null, website: t.website ?? null,
        category_provider: t.category ?? null, category_detailed: t.categoryDetailed ?? null, is_transfer: t.isTransfer ?? false,
        pending: t.pending ?? false, payment_channel: t.paymentChannel ?? null,
        raw: t.raw === undefined ? null : tx.json(t.raw as never), updated_at: new Date(),
      }));
      const touched: string[] = [];
      for (const part of chunks(rows)) {
        // category_user / category_rule / is_transfer_rule / note are never touched by sync.
        const ids = await tx<{ id: string }[]>`
          insert into fin.transactions ${tx(part)}
          on conflict (connection_id, external_id) do update set account_id = excluded.account_id, date = excluded.date,
            authorized_date = excluded.authorized_date, amount = excluded.amount, currency = excluded.currency,
            description = excluded.description, merchant = excluded.merchant, logo_url = excluded.logo_url,
            website = excluded.website, category_provider = excluded.category_provider,
            category_detailed = excluded.category_detailed, is_transfer = excluded.is_transfer, pending = excluded.pending,
            payment_channel = excluded.payment_channel, raw = excluded.raw, updated_at = excluded.updated_at
          returning id`;
        touched.push(...ids.map((r) => r.id));
      }
      const removed = b.transactions.removeExternalIds ?? [];
      for (const part of chunks(removed)) await tx`delete from fin.transactions where connection_id = ${c.id} and external_id in ${tx(part)}`;
      out.transactions = { upserted: rows.length, removed: removed.length };

      // Categorization rules for the rows just written (one set-based statement). Failure must not fail the sync.
      if (touched.length) {
        try {
          await tx.savepoint(async (sp) => {
            for (const part of chunks(touched, 5000)) await sp`select fin.apply_rules(${part}::uuid[])`;
          });
        } catch (e) {
          out.warnings = [`Categorization rules failed: ${(e as Error).message}`];
        }
      }
    }

    // Securities (shared across connections of the same provider).
    let sec = new Map<string, string>();
    if (b.securities?.length) {
      const uniq = [...new Map(b.securities.map((s) => [s.externalId, s])).values()];
      await tx`
        insert into fin.securities ${tx(uniq.map((s) => ({
          provider: c.provider, external_id: s.externalId, ticker: s.ticker ?? null, name: s.name ?? null, type: s.type ?? null,
          isin: s.isin ?? null, cusip: s.cusip ?? null, close_price: s.closePrice ?? null, close_price_as_of: s.closePriceAsOf ?? null,
          currency: s.currency ?? null, updated_at: new Date(),
        })))}
        on conflict (provider, external_id) do update set
          ticker = coalesce(excluded.ticker, fin.securities.ticker), name = coalesce(excluded.name, fin.securities.name),
          type = coalesce(excluded.type, fin.securities.type), isin = coalesce(excluded.isin, fin.securities.isin),
          cusip = coalesce(excluded.cusip, fin.securities.cusip),
          close_price = coalesce(excluded.close_price, fin.securities.close_price),
          close_price_as_of = coalesce(excluded.close_price_as_of, fin.securities.close_price_as_of),
          currency = coalesce(excluded.currency, fin.securities.currency), updated_at = excluded.updated_at`;
    }
    const secRows = await tx<{ id: string; external_id: string }[]>`select id, external_id from fin.securities where provider = ${c.provider}`;
    sec = new Map(secRows.map((r) => [r.external_id, r.id]));

    // Holdings: replace today's snapshot for this connection's investment accounts; plus optional backfill.
    if (b.holdings) {
      const invAccounts = b.accounts.filter((a) => a.type === "investment").map((a) => aid(a.externalId)).filter(Boolean) as string[];
      if (invAccounts.length) await tx`delete from fin.holding_snapshots where date = ${today} and account_id in ${tx(invAccounts)}`;
      out.holdings = b.holdings.length;
    }
    const holdRows = [...(b.holdingHistory ?? []), ...(b.holdings ?? []).map((h) => ({ ...h, date: today }))]
      .map((h) => ({
        account_id: aid(h.accountExternalId), security_id: sec.get(h.securityExternalId), date: h.date, quantity: h.quantity,
        price: h.price ?? null, value: h.value ?? null, cost_basis: h.costBasis ?? null, currency: h.currency ?? null,
      }))
      .filter((h) => h.account_id && h.security_id);
    for (const part of chunks(dedupe(holdRows, (h) => `${h.account_id}|${h.security_id}|${h.date}`), 1000)) {
      await tx`
        insert into fin.holding_snapshots ${tx(part)}
        on conflict (account_id, security_id, date) do update set quantity = excluded.quantity, price = excluded.price,
          value = excluded.value, cost_basis = excluded.cost_basis, currency = excluded.currency`;
    }

    if (b.investmentTransactions) {
      const rows = dedupe(b.investmentTransactions, (t) => t.externalId).filter((t) => aid(t.accountExternalId)).map((t) => ({
        connection_id: c.id, external_id: t.externalId, account_id: aid(t.accountExternalId)!,
        security_id: t.securityExternalId ? sec.get(t.securityExternalId) ?? null : null, date: t.date,
        description: t.description ?? null, type: t.type ?? null, subtype: t.subtype ?? null, quantity: t.quantity ?? null,
        price: t.price ?? null, amount: t.amount ?? null, fees: t.fees ?? null, currency: t.currency ?? null,
      }));
      for (const part of chunks(rows)) {
        await tx`
          insert into fin.investment_transactions ${tx(part)}
          on conflict (connection_id, external_id) do update set account_id = excluded.account_id,
            security_id = excluded.security_id, date = excluded.date, description = excluded.description, type = excluded.type,
            subtype = excluded.subtype, quantity = excluded.quantity, price = excluded.price, amount = excluded.amount,
            fees = excluded.fees, currency = excluded.currency`;
      }
      out.investment_transactions = rows.length;
    }

    if (b.recurring) {
      await tx`delete from fin.recurring_streams where connection_id = ${c.id}`;
      const rows = dedupe(b.recurring, (r) => r.externalId).map((r) => ({
        connection_id: c.id, external_id: r.externalId, account_id: r.accountExternalId ? aid(r.accountExternalId) ?? null : null,
        direction: r.direction, description: r.description ?? null, merchant: r.merchant ?? null, category: r.category ?? null,
        frequency: r.frequency ?? null, average_amount: r.averageAmount ?? null, last_amount: r.lastAmount ?? null,
        first_date: r.firstDate ?? null, last_date: r.lastDate ?? null, predicted_next_date: r.predictedNextDate ?? null,
        is_active: r.isActive ?? true, status: r.status ?? null, updated_at: new Date(),
      }));
      if (rows.length) await tx`insert into fin.recurring_streams ${tx(rows)}`;
      out.recurring = rows.length;
    }

    // Cursor last, in the same transaction: a failed apply never skips data.
    await tx`update fin.connections set cursor = ${b.cursor === undefined ? null : tx.json(b.cursor as never)} where id = ${c.id}`;
    return out;
  });
}

/** Sync every active connection (or one) and log a sync_runs row. */
export async function syncAll(reason: SyncReason, opts: { connectionId?: string } = {}) {
  const sql = db();
  const conns = opts.connectionId
    ? await sql<{ id: string }[]>`select id from fin.connections where id = ${opts.connectionId}`
    : await sql<{ id: string }[]>`select id from fin.connections where status <> 'disconnected' order by created_at`;
  const [run] = await sql<{ id: number }[]>`
    insert into fin.sync_runs (kind, connection_id) values (${reason}, ${opts.connectionId ?? null}) returning id`;
  const results: SyncSummary[] = [];
  for (const c of conns) {
    try {
      results.push(await syncConnection(c.id, reason));
    } catch (e) {
      results.push({ connection: c.id, institution: null, errors: [(e as Error).message] });
    }
  }
  const ok = results.every((r) => r.errors.length === 0);
  await sql`update fin.sync_runs set finished_at = now(), ok = ${ok}, summary = ${sql.json(results as never)} where id = ${run.id}`;
  return results;
}
