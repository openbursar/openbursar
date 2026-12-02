// Sync core: the only code that writes provider data. Providers return a normalized SyncBatch;
// this module maps external ids to internal ones and applies the batch atomically.
//
// D1 notes (see work/cloudflare.md):
//   * db.batch() is ONE implicit transaction: the whole provider batch, including the cursor, commits or nothing does.
//   * a statement may bind at most 100 parameters, so every multi-row write binds ONE JSON array and expands it with
//     json_each() (a row per element, ids resolved by joining on external ids).
//   * leases are epoch-millisecond columns compared in SQL against a timestamp computed here.
//   * the categorization rules run as one more set-based statement right after the batch (a rules failure must never
//     fail the sync, so it is not part of the atomic batch).
import { all, bindEnv, db, exec, first, inList, json, prepare, raw, sql, type Env, type ExecutionContext, type Sql } from "./db";
import { decrypt, deriveKey, encrypt } from "./crypto";
import { baseUrl, DEFAULT_ORIGIN } from "./settings";
import { applyRulesSql, compiledRules } from "./rules";
import { collectInvestmentInstitutions, detectTransferPairIds, looksLikeTransfer, shiftIsoDate, type PairTx } from "./transfers";
import { reclassifyExistingTransfers } from "./transfer-backfill";
import { backfillInitialReviewed } from "./review-backfill";
import { getProvider, providerCtx, ProviderError, type Connected, type SyncBatch, type SyncReason } from "./providers";
import { runInBackground } from "./background";
import { refreshBenchmark } from "./benchmark";

type Conn = { id: string; provider: string; external_id: string; secret_enc: string | null; cursor: string | null; institution_name: string | null };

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

export const LEASE_MS = 5 * 60_000;
export const REFRESH_COOLDOWN_MS = 5 * 60_000;

/** Keep the last row per key (live values override backfill for the same day). */
const dedupe = <T>(xs: T[], key: (x: T) => string) => [...new Map(xs.map((x) => [key(x), x])).values()];
const chunks = <T>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));
const iso = (ms = Date.now()) => new Date(ms).toISOString();
const nonBlank = (s: string | null | undefined): string | null => {
  const t = s?.trim();
  return t ? t : null;
};

/** Dollars (provider float) to integer cents, rounding half away from zero and shaking off float noise (1.005 -> 101). */
export function toCents(n: number | null | undefined): number | null {
  if (n == null || !Number.isFinite(n)) return null;
  const x = Number((n * 100).toPrecision(15));
  return Math.sign(x) * Math.round(Math.abs(x));
}

// ---------- connections ----------

export async function createConnection(providerId: string, c: Connected): Promise<string> {
  const row = await first<{ id: string }>(sql`
    insert into fin_connections (id, provider, external_id, institution_name, secret_enc, expires_at)
    values (${crypto.randomUUID()}, ${providerId}, ${c.externalId}, ${c.institution ?? null}, ${c.secret ? encrypt(c.secret) : null}, ${c.expiresAt ?? null})
    on conflict (provider, external_id) do update set
      secret_enc = excluded.secret_enc, institution_name = coalesce(excluded.institution_name, fin_connections.institution_name),
      status = 'ok', error = null
    returning id`);
  return String(row!.id);
}

async function loadConn(id: string): Promise<Conn | undefined> {
  return first<Conn>(sql`select id, provider, external_id, secret_enc, cursor, institution_name from fin_connections where id = ${id}`);
}
const ref = (c: Conn) => ({ externalId: c.external_id, secret: c.secret_enc ? decrypt(c.secret_enc) : null, cursor: c.cursor ? (JSON.parse(c.cursor) as unknown) : null });

/** Disconnect: revoke at the provider (e.g. Plaid /item/remove stops billing), then delete or keep history. */
export async function disconnectConnection(id: string, opts: { keepHistory?: boolean } = {}) {
  const c = await loadConn(id);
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
    await exec(sql`update fin_connections set secret_enc = null, cursor = null, status = 'disconnected', error = null where id = ${id}`);
  } else {
    await exec(sql`delete from fin_connections where id = ${id}`);
  }
  return { removed: true, provider_error: providerError };
}

// ---------- sync ----------

/**
 * Sync one connection. A lease (random id + expiry in epoch ms) prevents concurrent syncs of the same connection.
 * A caller that finds the lease taken records sync_requested_at; the holder re-runs before releasing
 * if a request arrived after it started, so webhooks are never lost.
 */
export async function syncConnection(id: string, reason: SyncReason): Promise<SyncSummary> {
  const lease = crypto.randomUUID();
  const now = Date.now();
  const got = await first(sql`
    update fin_connections set sync_lease = ${lease}, sync_lease_until = ${now + LEASE_MS}
    where id = ${id} and status <> 'disconnected' and (sync_lease_until is null or sync_lease_until < ${now})
    returning id`);
  if (!got) {
    await exec(sql`update fin_connections set sync_requested_at = ${now} where id = ${id}`);
    return { connection: id, institution: null, skipped: "sync in progress; queued a follow-up run", errors: [] };
  }
  let summary: SyncSummary | undefined;
  try {
    for (let pass = 0; pass < 3; pass++) {
      // First pass: count requests that arrived since the lease was taken (conservative: may cost one extra run).
      const started = pass === 0 ? now : Date.now();
      summary = await syncOnce(id, reason);
      // Out of passes: leave any newer request recorded rather than clearing it without running it.
      if (pass === 2) break;
      const again = await first(sql`
        update fin_connections set sync_requested_at = null, sync_lease_until = ${Date.now() + LEASE_MS}
        where id = ${id} and sync_lease = ${lease} and sync_requested_at >= ${started} returning id`);
      if (!again) break;
    }
  } finally {
    await exec(sql`update fin_connections set sync_lease = null, sync_lease_until = null where id = ${id} and sync_lease = ${lease}`);
  }
  return summary!;
}

async function syncOnce(id: string, reason: SyncReason): Promise<SyncSummary> {
  const c = await loadConn(id);
  if (!c) return { connection: id, institution: null, skipped: "not found", errors: [] };
  const s: SyncSummary = { connection: id, provider: c.provider, institution: c.institution_name, errors: [] };
  try {
    const p = getProvider(c.provider);
    const ctx = await providerCtx(p, reason);
    const batch = await p.sync(ctx, ref(c));
    const { warnings: ruleWarnings, ...applied } = await applyBatch(c, batch, ctx.today);
    Object.assign(s, applied);
    s.errors.push(...(batch.warnings ?? []), ...(ruleWarnings ?? []));
    // The cursor, status and last_synced_at were written atomically with the data; this only records warnings.
    if (s.errors.length) await exec(sql`update fin_connections set error = ${s.errors.join("\n")} where id = ${id}`);
  } catch (e) {
    const pe = e instanceof ProviderError ? e : null;
    s.errors.push(pe?.hint ?? (e as Error).message);
    await exec(sql`update fin_connections set status = ${pe?.needsReauth ? "needs_reauth" : "error"}, error = ${s.errors.join("\n")} where id = ${id}`);
  }
  return s;
}

const x = (path: string) => `json_extract(j.value,'$.${path}')`;

/**
 * Build the statements for one provider batch (no I/O). Rows travel as JSON arrays, ids are resolved in SQL.
 * `known*` are the external ids already stored plus those in the batch, so dropped rows are counted exactly.
 */
export function buildStatements(
  connId: string,
  provider: string,
  b: SyncBatch,
  today: string,
  stamp: string,
  knownAccounts: Set<string>,
  knownSecurities: Set<string>,
  accountsWithPriorTx: ReadonlySet<string> = new Set(),
) {
  const out: Partial<SyncSummary> = {};
  const s: Sql[] = [];
  const aOk = (ext: string) => knownAccounts.has(ext);

  // Accounts (never deleted by sync; an account that disappears keeps its history).
  if (b.accounts.length) {
    s.push(sql`
      insert into fin_accounts (connection_id, external_id, name, official_name, mask, type, subtype, currency, current_balance_cents, available_balance_cents, credit_limit_cents, balance_updated_at, raw)
      select ${connId}, ${raw(x("e"))}, ${raw(x("name"))}, ${raw(x("official"))}, ${raw(x("mask"))}, ${raw(x("type"))}, ${raw(x("subtype"))}, ${raw(x("currency"))},
             ${raw(x("cur"))}, ${raw(x("avail"))}, ${raw(x("lim"))}, ${stamp}, ${raw(x("raw"))}
      from json_each(${json(b.accounts.map((a) => ({
        e: a.externalId, name: a.name, official: a.officialName ?? null, mask: a.mask ?? null, type: a.type, subtype: a.subtype ?? null,
        currency: a.currency ?? null, cur: toCents(a.current), avail: toCents(a.available), lim: toCents(a.limit), raw: a.raw === undefined ? null : JSON.stringify(a.raw),
      })))}) j where true
      on conflict (connection_id, external_id) do update set name = excluded.name, official_name = excluded.official_name, mask = excluded.mask,
        type = excluded.type, subtype = excluded.subtype, currency = excluded.currency, current_balance_cents = excluded.current_balance_cents,
        available_balance_cents = excluded.available_balance_cents, credit_limit_cents = excluded.credit_limit_cents,
        balance_updated_at = excluded.balance_updated_at, raw = excluded.raw`);
  }
  out.accounts = b.accounts.length;

  // Balance snapshot for today, plus optional backfill (live values override backfill for the same day).
  const snaps = dedupe([
    ...(b.balanceHistory ?? []).map((h) => ({ e: h.accountExternalId, d: h.date, cur: toCents(h.current), avail: toCents(h.available), lim: null as number | null })),
    ...b.accounts.map((a) => ({ e: a.externalId, d: today, cur: toCents(a.current), avail: toCents(a.available), lim: toCents(a.limit) })),
  ].filter((r) => aOk(r.e)), (r) => `${r.e}|${r.d}`);
  for (const part of chunks(snaps, 2000)) {
    s.push(sql`
      insert into fin_balance_snapshots (account_id, date, current_cents, available_cents, credit_limit_cents)
      select a.id, ${raw(x("d"))}, ${raw(x("cur"))}, ${raw(x("avail"))}, ${raw(x("lim"))}
      from json_each(${json(part)}) j join fin_accounts a on a.connection_id = ${connId} and a.external_id = ${raw(x("e"))} where true
      on conflict (account_id, date) do update set current_cents = excluded.current_cents, available_cents = excluded.available_cents,
        credit_limit_cents = coalesce(excluded.credit_limit_cents, fin_balance_snapshots.credit_limit_cents)`);
  }

  // Transactions. category_user / category_rule / is_transfer_rule / note are never touched by sync.
  // reviewed_at is set on insert only during an account's first transaction import; updates never overwrite reviewed_at.
  let touchedExternalIds: string[] = [];
  if (b.transactions) {
    const rows = dedupe(b.transactions.upsert, (t) => t.externalId).filter((t) => aOk(t.accountExternalId));
    touchedExternalIds = rows.map((t) => t.externalId);
    for (const part of chunks(rows, 500)) {
      s.push(sql`
        insert into fin_transactions (connection_id, external_id, account_id, date, authorized_date, amount_cents, currency, description, merchant, logo_url, website,
          category_provider, category_detailed, is_transfer, pending, payment_channel, reviewed_at, updated_at)
        select ${connId}, ${raw(x("e"))}, a.id, ${raw(x("d"))}, ${raw(x("ad"))}, ${raw(x("amt"))}, ${raw(x("cur"))}, ${raw(x("desc"))}, ${raw(x("m"))}, ${raw(x("logo"))}, ${raw(x("web"))},
          ${raw(x("cat"))}, ${raw(x("catd"))}, ${raw(x("tr"))}, ${raw(x("pend"))}, ${raw(x("ch"))}, ${raw(x("rev"))}, ${stamp}
        from json_each(${json(part.map((t) => ({
          e: t.externalId, a: t.accountExternalId, d: t.date, ad: t.authorizedDate ?? null, amt: toCents(t.amount), cur: t.currency ?? null, desc: t.description,
          m: nonBlank(t.merchant), logo: t.logoUrl ?? null, web: t.website ?? null, cat: t.category ?? null, catd: t.categoryDetailed ?? null,
          tr: t.isTransfer ? 1 : 0, pend: t.pending ? 1 : 0, ch: t.paymentChannel ?? null,
          rev: accountsWithPriorTx.has(t.accountExternalId) ? null : stamp,
        })))}) j join fin_accounts a on a.connection_id = ${connId} and a.external_id = ${raw(x("a"))} where true
        on conflict (connection_id, external_id) do update set account_id = excluded.account_id, date = excluded.date, authorized_date = excluded.authorized_date,
          amount_cents = excluded.amount_cents, currency = excluded.currency, description = excluded.description, merchant = excluded.merchant,
          logo_url = excluded.logo_url, website = excluded.website, category_provider = excluded.category_provider,
          category_detailed = excluded.category_detailed, is_transfer = excluded.is_transfer, pending = excluded.pending,
          payment_channel = excluded.payment_channel, updated_at = excluded.updated_at`);
    }
    const removed = b.transactions.removeExternalIds ?? [];
    for (const part of chunks(removed, 5000)) {
      s.push(sql`delete from fin_transactions where connection_id = ${connId} and external_id in ${inList(part)}`);
    }
    out.transactions = { upserted: rows.length, removed: removed.length };
  }

  // Securities (shared across connections of the same provider).
  if (b.securities?.length) {
    const uniq = dedupe(b.securities, (q) => q.externalId);
    s.push(sql`
      insert into fin_securities (provider, external_id, ticker, name, type, isin, cusip, close_price, close_price_as_of, currency, updated_at)
      select ${provider}, ${raw(x("e"))}, ${raw(x("t"))}, ${raw(x("n"))}, ${raw(x("ty"))}, ${raw(x("isin"))}, ${raw(x("cusip"))}, ${raw(x("p"))}, ${raw(x("pd"))}, ${raw(x("cur"))}, ${stamp}
      from json_each(${json(uniq.map((q) => ({ e: q.externalId, t: q.ticker ?? null, n: q.name ?? null, ty: q.type ?? null, isin: q.isin ?? null, cusip: q.cusip ?? null,
        p: q.closePrice ?? null, pd: q.closePriceAsOf ?? null, cur: q.currency ?? null })))}) j where true
      on conflict (provider, external_id) do update set
        ticker = coalesce(excluded.ticker, fin_securities.ticker), name = coalesce(excluded.name, fin_securities.name),
        type = coalesce(excluded.type, fin_securities.type), isin = coalesce(excluded.isin, fin_securities.isin),
        cusip = coalesce(excluded.cusip, fin_securities.cusip), close_price = coalesce(excluded.close_price, fin_securities.close_price),
        close_price_as_of = coalesce(excluded.close_price_as_of, fin_securities.close_price_as_of),
        currency = coalesce(excluded.currency, fin_securities.currency), updated_at = excluded.updated_at`);
  }

  // Holdings: replace today's snapshot for this connection's investment accounts; plus optional backfill.
  if (b.holdings) {
    const invAccounts = b.accounts.filter((a) => a.type === "investment").map((a) => a.externalId);
    if (invAccounts.length) {
      s.push(sql`
        delete from fin_holding_snapshots where date = ${today}
          and account_id in (select id from fin_accounts where connection_id = ${connId} and external_id in ${inList(invAccounts)})`);
    }
    out.holdings = b.holdings.length;
  }
  const holdRows = dedupe([...(b.holdingHistory ?? []), ...(b.holdings ?? []).map((h) => ({ ...h, date: today }))], (h) => `${h.accountExternalId}|${h.securityExternalId}|${h.date}`)
    .filter((h) => aOk(h.accountExternalId) && knownSecurities.has(h.securityExternalId));
  for (const part of chunks(holdRows, 1500)) {
    s.push(sql`
      insert into fin_holding_snapshots (account_id, security_id, date, quantity, price, value_cents, cost_basis_cents, currency)
      select a.id, sec.id, ${raw(x("d"))}, ${raw(x("q"))}, ${raw(x("p"))}, ${raw(x("v"))}, ${raw(x("cb"))}, ${raw(x("cur"))}
      from json_each(${json(part.map((h) => ({ a: h.accountExternalId, s: h.securityExternalId, d: h.date, q: h.quantity, p: h.price ?? null, v: toCents(h.value), cb: toCents(h.costBasis), cur: h.currency ?? null })))}) j
      join fin_accounts a on a.connection_id = ${connId} and a.external_id = ${raw(x("a"))}
      join fin_securities sec on sec.provider = ${provider} and sec.external_id = ${raw(x("s"))} where true
      on conflict (account_id, security_id, date) do update set quantity = excluded.quantity, price = excluded.price,
        value_cents = excluded.value_cents, cost_basis_cents = excluded.cost_basis_cents, currency = excluded.currency`);
  }

  if (b.investmentTransactions) {
    const rows = dedupe(b.investmentTransactions, (t) => t.externalId).filter((t) => aOk(t.accountExternalId));
    for (const part of chunks(rows, 500)) {
      s.push(sql`
        insert into fin_investment_transactions (connection_id, external_id, account_id, security_id, date, description, type, subtype, quantity, price, amount_cents, fees_cents, currency)
        select ${connId}, ${raw(x("e"))}, a.id, sec.id, ${raw(x("d"))}, ${raw(x("desc"))}, ${raw(x("ty"))}, ${raw(x("st"))}, ${raw(x("q"))}, ${raw(x("p"))}, ${raw(x("amt"))}, ${raw(x("fees"))}, ${raw(x("cur"))}
        from json_each(${json(part.map((t) => ({ e: t.externalId, a: t.accountExternalId, s: t.securityExternalId ?? null, d: t.date, desc: t.description ?? null,
          ty: t.type ?? null, st: t.subtype ?? null, q: t.quantity ?? null, p: t.price ?? null, amt: toCents(t.amount), fees: toCents(t.fees), cur: t.currency ?? null })))}) j
        join fin_accounts a on a.connection_id = ${connId} and a.external_id = ${raw(x("a"))}
        left join fin_securities sec on sec.provider = ${provider} and sec.external_id = ${raw(x("s"))} where true
        on conflict (connection_id, external_id) do update set account_id = excluded.account_id, security_id = excluded.security_id, date = excluded.date,
          description = excluded.description, type = excluded.type, subtype = excluded.subtype, quantity = excluded.quantity, price = excluded.price,
          amount_cents = excluded.amount_cents, fees_cents = excluded.fees_cents, currency = excluded.currency`);
    }
    out.investment_transactions = rows.length;
  }

  if (b.recurring) {
    s.push(sql`delete from fin_recurring_streams where connection_id = ${connId}`);
    const rows = dedupe(b.recurring, (r) => r.externalId);
    if (rows.length) {
      s.push(sql`
        insert into fin_recurring_streams (connection_id, external_id, account_id, direction, description, merchant, category, frequency, average_amount_cents, last_amount_cents,
          first_date, last_date, predicted_next_date, is_active, status, updated_at)
        select ${connId}, ${raw(x("e"))}, a.id, ${raw(x("dir"))}, ${raw(x("desc"))}, ${raw(x("m"))}, ${raw(x("cat"))}, ${raw(x("f"))}, ${raw(x("avg"))}, ${raw(x("last"))},
          ${raw(x("fd"))}, ${raw(x("ld"))}, ${raw(x("nd"))}, ${raw(x("act"))}, ${raw(x("st"))}, ${stamp}
        from json_each(${json(rows.map((r) => ({ e: r.externalId, a: r.accountExternalId ?? null, dir: r.direction, desc: r.description ?? null, m: nonBlank(r.merchant),
          cat: r.category ?? null, f: r.frequency ?? null, avg: toCents(r.averageAmount), last: toCents(r.lastAmount), fd: r.firstDate ?? null, ld: r.lastDate ?? null,
          nd: r.predictedNextDate ?? null, act: r.isActive === false ? 0 : 1, st: r.status ?? null })))}) j
        left join fin_accounts a on a.connection_id = ${connId} and a.external_id = ${raw(x("a"))} where true`);
    }
    out.recurring = rows.length;
  }

  // Cursor last, in the same atomic batch as the data: a failed apply never skips data.
  s.push(sql`
    update fin_connections set cursor = ${json(b.cursor === undefined ? null : b.cursor)}, last_synced_at = ${stamp},
      status = ${b.status === "needs_reauth" ? "needs_reauth" : "ok"}, error = ${b.warnings?.length ? b.warnings.join("\n") : null}
    where id = ${connId}`);
  return { statements: s, out, touchedExternalIds };
}

/** Apply a provider batch atomically (one D1 batch): accounts, transactions, snapshots, holdings, cursor. Then run the rules. */
export async function applyBatch(c: Pick<Conn, "id" | "provider">, b: SyncBatch, today: string) {
  const stamp = iso();
  const [accts, secs, priorTxAccts] = await Promise.all([
    all<{ external_id: string }>(sql`select external_id from fin_accounts where connection_id = ${c.id}`),
    b.holdings?.length || b.holdingHistory?.length || b.investmentTransactions?.length
      ? all<{ external_id: string }>(sql`select external_id from fin_securities where provider = ${c.provider}`)
      : Promise.resolve([] as { external_id: string }[]),
    b.transactions?.upsert.length
      ? all<{ external_id: string }>(sql`
          select distinct a.external_id
          from fin_accounts a
          join fin_transactions t on t.account_id = a.id
          where a.connection_id = ${c.id}`)
      : Promise.resolve([] as { external_id: string }[]),
  ]);
  const knownAccounts = new Set([...accts.map((r) => r.external_id), ...b.accounts.map((a) => a.externalId)]);
  const knownSecurities = new Set([...secs.map((r) => r.external_id), ...(b.securities ?? []).map((q) => q.externalId)]);
  const accountsWithPriorTx = new Set(priorTxAccts.map((r) => r.external_id));

  const { batch: preparedBatch, extraPairUpdateIds } = await prepareBatchTransfers(c.id, b);
  const { statements, out, touchedExternalIds } = buildStatements(
    c.id,
    c.provider,
    preparedBatch,
    today,
    stamp,
    knownAccounts,
    knownSecurities,
    accountsWithPriorTx,
  );
  if (extraPairUpdateIds.length) {
    for (const part of chunks(extraPairUpdateIds, 5000)) {
      statements.push(sql`
        update fin_transactions set is_transfer = 1
        where id in ${inList(part)} and is_transfer_rule is null and is_transfer = 0`);
    }
  }
  await batchRun(statements);

  const result: Partial<SyncSummary> & { warnings?: string[] } = out;
  // Categorization rules for the rows just written (set-based). Failure must not fail the sync.
  if (touchedExternalIds.length) {
    try {
      const rules = await compiledRules();
      for (const part of chunks(touchedExternalIds, 5000)) {
        await exec(applyRulesSql(rules, sql`t.connection_id = ${c.id} and t.external_id in ${inList(part)}`));
      }
    } catch (e) {
      result.warnings = [`Categorization rules failed: ${(e as Error).message}`];
    }
  }
  return result;
}

async function prepareBatchTransfers(connId: string, b: SyncBatch): Promise<{ batch: SyncBatch; extraPairUpdateIds: string[] }> {
  const upsert = b.transactions?.upsert;
  if (!upsert?.length) return { batch: b, extraPairUpdateIds: [] };

  const allAccts = await all<{
    id: string; connection_id: string; external_id: string; name: string | null;
    type: string | null; currency: string | null; institution_name: string | null; status: string;
  }>(sql`
    select a.id, a.connection_id, a.external_id, a.name, a.type, a.currency, c.institution_name, c.status
    from fin_accounts a join fin_connections c on c.id = a.connection_id`);

  const connAccountIds = new Map<string, { id: string; type: string | null; currency: string | null }>();
  for (const a of allAccts) {
    if (a.connection_id === connId) connAccountIds.set(a.external_id, { id: a.id, type: a.type, currency: a.currency });
  }
  for (const a of b.accounts) {
    const prev = connAccountIds.get(a.externalId);
    connAccountIds.set(a.externalId, {
      id: prev?.id ?? `__new__:${a.externalId}`,
      type: a.type,
      currency: a.currency ?? prev?.currency ?? null,
    });
  }

  const investmentInstitutions = collectInvestmentInstitutions([
    ...allAccts,
    ...b.accounts.map((a) => ({ connection_id: connId, name: a.name, type: a.type, institution_name: null, status: "ok" })),
  ]);

  const enriched = upsert.map((t) => {
    if (t.isTransfer) return t;
    const acct = connAccountIds.get(t.accountExternalId);
    if (looksLikeTransfer({
      category: t.category,
      categoryDetailed: t.categoryDetailed,
      merchant: t.merchant,
      description: t.description,
      accountType: acct?.type ?? null,
      investmentInstitutions,
    })) {
      return { ...t, isTransfer: true };
    }
    return t;
  });

  const hasCredit = allAccts.some((a) => a.type === "credit") || b.accounts.some((a) => a.type === "credit");
  const hasDepository = allAccts.some((a) => a.type === "depository") || b.accounts.some((a) => a.type === "depository");
  const extraPairUpdateIds: string[] = [];

  if (hasCredit && hasDepository) {
    const dates = enriched.map((t) => t.date).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
    if (dates.length) {
      const lo = shiftIsoDate(dates[0], -3);
      const hi = shiftIsoDate(dates[dates.length - 1], 3);
      const existing = await all<PairTx & { connection_id: string; external_id: string }>(sql`
        select t.id, t.connection_id, t.external_id, t.account_id, a.type as account_type, coalesce(t.currency, a.currency) as currency,
               t.date, t.amount_cents, t.merchant, t.description, t.category_provider, t.category_detailed,
               t.payment_channel, t.is_transfer, t.is_transfer_rule
        from fin_transactions t
        join fin_accounts a on a.id = t.account_id
        where t.date between ${lo} and ${hi}`);

      const upsertExt = new Set(enriched.map((t) => t.externalId));
      const removedExt = new Set(b.transactions?.removeExternalIds ?? []);
      const ruleByExt = new Map<string, number | boolean | null>();
      const remainingExisting: PairTx[] = [];
      for (const row of existing) {
        if (row.connection_id === connId && upsertExt.has(row.external_id)) {
          ruleByExt.set(row.external_id, row.is_transfer_rule);
          continue;
        }
        if (row.connection_id === connId && removedExt.has(row.external_id)) continue;
        remainingExisting.push(row);
      }

      const incomingPairTxs: PairTx[] = [];
      for (const t of dedupe(enriched, (r) => r.externalId)) {
        const acct = connAccountIds.get(t.accountExternalId);
        const amtCents = toCents(t.amount);
        if (!acct || amtCents == null || !/^\d{4}-\d{2}-\d{2}$/.test(t.date)) continue;
        incomingPairTxs.push({
          id: `__in__:${t.externalId}`,
          account_id: acct.id,
          account_type: acct.type,
          currency: t.currency ?? acct.currency ?? null,
          date: t.date,
          amount_cents: amtCents,
          merchant: nonBlank(t.merchant),
          description: t.description,
          category_provider: t.category ?? null,
          category_detailed: t.categoryDetailed ?? null,
          payment_channel: t.paymentChannel ?? null,
          is_transfer: t.isTransfer ? 1 : 0,
          is_transfer_rule: ruleByExt.get(t.externalId) ?? null,
        });
      }

      const markIds = detectTransferPairIds([...remainingExisting, ...incomingPairTxs]);
      const markIncoming = new Set<string>();
      for (const id of markIds) {
        if (id.startsWith("__in__:")) markIncoming.add(id.slice("__in__:".length));
        else extraPairUpdateIds.push(id);
      }
      if (markIncoming.size) {
        for (let i = 0; i < enriched.length; i++) {
          if (markIncoming.has(enriched[i].externalId)) enriched[i] = { ...enriched[i], isTransfer: true };
        }
      }
    }
  }

  return {
    batch: { ...b, transactions: { ...b.transactions, upsert: enriched } },
    extraPairUpdateIds,
  };
}

async function batchRun(statements: Sql[]) {
  const d = db();
  if (statements.length) await d.batch(statements.map((q) => prepare(q, d)));
}

export class ConnectionNotFoundError extends Error {
  constructor(connectionId: string) {
    super(`Connection not found: ${connectionId}`);
    this.name = "ConnectionNotFoundError";
  }
}

/** Sync every active connection (or one) sequentially and log a sync_runs row. */
export async function syncAll(reason: SyncReason, opts: { connectionId?: string } = {}) {
  const conns = opts.connectionId
    ? await all<{ id: string }>(sql`select id from fin_connections where id = ${opts.connectionId}`)
    : await all<{ id: string }>(sql`select id from fin_connections where status <> 'disconnected' order by created_at`);
  if (opts.connectionId && !conns.length) throw new ConnectionNotFoundError(opts.connectionId);
  const run = await first<{ id: number }>(sql`insert into fin_sync_runs (kind, connection_id) values (${reason}, ${opts.connectionId ?? null}) returning id`);
  const results: SyncSummary[] = [];
  for (const c of conns) {
    try {
      results.push(await syncConnection(c.id, reason));
    } catch (e) {
      results.push({ connection: c.id, institution: null, errors: [(e as Error).message] });
    }
  }
  const ok = results.every((r) => r.errors.length === 0);
  await exec(sql`update fin_sync_runs set finished_at = ${iso()}, ok = ${ok}, summary = ${json(results)} where id = ${run!.id}`);
  try {
    await reclassifyExistingTransfers();
  } catch (e) {
    console.error("[transfer-backfill] failed:", (e as Error).message);
  }
  try {
    await backfillInitialReviewed();
  } catch (e) {
    console.error("[review-backfill] failed:", (e as Error).message);
  }
  return results;
}

/** The most recent "refresh" run inside the cooldown window (MCP `refresh` tool and the dashboard button share it). */
export async function recentRefresh(): Promise<{ started_at: string } | undefined> {
  return first<{ started_at: string }>(sql`
    select started_at from fin_sync_runs where kind = 'refresh' and started_at > ${iso(Date.now() - REFRESH_COOLDOWN_MS)}
    order by started_at desc limit 1`);
}

/** Epoch ms until which the "Sync now" button is cooling down, or null. */
export async function refreshCooldownUntil(): Promise<number | null> {
  const r = await recentRefresh();
  return r ? new Date(r.started_at).getTime() + REFRESH_COOLDOWN_MS : null;
}

/** Is any connection holding a live sync lease? */
export async function anySyncing(): Promise<boolean> {
  return !!(await first(sql`select 1 as x from fin_connections where sync_lease_until > ${Date.now()} limit 1`));
}

// ---------- scheduled (cron) ----------

/** Bearer token for the server-to-self calls of the cron fan-out and for /api/cron/*. Derived from the passphrase. */
export const cronToken = () => deriveKey("cron").toString("hex");

/**
 * Cron Trigger entry point (call from `scheduled(controller, env, ctx)` in the Worker entry).
 *
 * Free-plan limits are per invocation (10 ms CPU, 50 external subrequests), and one Plaid item takes about 5 to 7
 * external calls, so the cron invocation does not sync: it FANS OUT, dispatching one self-request per connection
 * (`POST /api/cron/connection {id}`), each of which is its own invocation with fresh limits and runs its sync in
 * its own waitUntil. Transport, in order: the `SELF` service binding if configured, otherwise a fetch to the public
 * origin (BASE_URL or the origin remembered from the dashboard). If neither is known (first run, local dev) or a
 * dispatch fails, that connection is synced inline in this invocation. Each child writes its own fin_sync_runs row
 * (kind 'cron'); inline runs write one row for the batch.
 */
export async function runScheduledSync(env: Env, ctx: ExecutionContext, opts: { inline?: boolean } = {}) {
  const result = await dispatchScheduledSync(env, ctx, opts);
  // Benchmark refresh: after the sync work is dispatched, in its own waitUntil, never throws, never part of the result.
  runInBackground(ctx, async () => { await refreshBenchmark(); });
  return result;
}

async function dispatchScheduledSync(env: Env, ctx: ExecutionContext, opts: { inline?: boolean }) {
  bindEnv(env);
  const conns = await all<{ id: string }>(sql`select id from fin_connections where status <> 'disconnected' order by created_at`);
  if (!conns.length) return { dispatched: 0, inline: 0 };
  const origin = await baseUrl();
  const remote = !opts.inline && (!!env.SELF || origin !== DEFAULT_ORIGIN);
  if (!remote) {
    ctx.waitUntil(syncAll("cron").then(() => undefined));
    return { dispatched: 0, inline: conns.length };
  }
  const token = cronToken();
  const post = (id: string) => {
    const url = env.SELF ? "https://self/api/cron/connection" : `${origin}/api/cron/connection`;
    const init = { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ id }) };
    return env.SELF ? env.SELF.fetch(url, init) : fetch(url, init);
  };
  for (const c of conns) {
    ctx.waitUntil((async () => {
      try {
        const r = await post(c.id);
        if (r.ok) return;
        console.warn(`cron dispatch for ${c.id} failed with ${r.status}; syncing inline`);
      } catch (e) {
        console.warn(`cron dispatch for ${c.id} failed (${(e as Error).message}); syncing inline`);
      }
      await syncAll("cron", { connectionId: c.id });
    })());
  }
  return { dispatched: conns.length, inline: 0 };
}
