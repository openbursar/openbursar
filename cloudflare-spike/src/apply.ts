// Minimal D1 version of lib/sync.ts applyBatch for the spike.
// Key D1 constraint: at most 100 bound parameters per statement, so multi-row inserts bind ONE JSON array
// and expand it in SQL with json_each(). One statement can carry thousands of rows (limit: 2 MB per bound value).
import type { SyncBatch } from "../../lib/providers/types";

const chunks = <T>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));
const dedupe = <T>(xs: T[], key: (x: T) => string) => [...new Map(xs.map((x) => [key(x), x])).values()];
const j = (x: unknown) => JSON.stringify(x);
const nowIso = () => new Date().toISOString();
const x = (path: string) => `json_extract(j.value,'$.${path}')`;

export async function ensureConnection(db: D1Database, provider: string, externalId: string, institution: string): Promise<string> {
  await db.prepare(
    `insert into fin_connections (provider, external_id, institution_name) values (?1, ?2, ?3)
     on conflict (provider, external_id) do nothing`,
  ).bind(provider, externalId, institution).run();
  const r = await db.prepare(`select id from fin_connections where provider = ?1 and external_id = ?2`).bind(provider, externalId).first<{ id: string }>();
  return r!.id;
}

/** Build the statements for one provider batch. Pure (no I/O) so CPU cost of building vs running can be measured separately. */
export function buildStatements(db: D1Database, connId: string, provider: string, b: SyncBatch, today: string): D1PreparedStatement[] {
  const s: D1PreparedStatement[] = [];
  const stamp = nowIso();

  if (b.accounts.length) {
    s.push(db.prepare(
      `insert into fin_accounts (connection_id, external_id, name, official_name, mask, type, subtype, currency, current_balance, available_balance, credit_limit, balance_updated_at, raw)
       select ?1, ${x("e")}, ${x("name")}, ${x("official")}, ${x("mask")}, ${x("type")}, ${x("subtype")}, ${x("currency")}, ${x("cur")}, ${x("avail")}, ${x("lim")}, ?3, ${x("raw")}
       from json_each(?2) j where true
       on conflict (connection_id, external_id) do update set name=excluded.name, official_name=excluded.official_name, mask=excluded.mask,
         type=excluded.type, subtype=excluded.subtype, currency=excluded.currency, current_balance=excluded.current_balance,
         available_balance=excluded.available_balance, credit_limit=excluded.credit_limit, balance_updated_at=excluded.balance_updated_at, raw=excluded.raw`,
    ).bind(connId, j(b.accounts.map((a) => ({
      e: a.externalId, name: a.name, official: a.officialName ?? null, mask: a.mask ?? null, type: a.type, subtype: a.subtype ?? null,
      currency: a.currency ?? null, cur: a.current ?? null, avail: a.available ?? null, lim: a.limit ?? null, raw: a.raw === undefined ? null : j(a.raw),
    }))), stamp));
  }

  // Balance snapshots: backfill + today's balance, joined to internal account ids in SQL.
  const snaps = dedupe([
    ...(b.balanceHistory ?? []).map((h) => ({ e: h.accountExternalId, d: h.date, cur: h.current, avail: h.available ?? null, lim: null as number | null })),
    ...b.accounts.map((a) => ({ e: a.externalId, d: today, cur: a.current ?? null, avail: a.available ?? null, lim: a.limit ?? null })),
  ], (r) => `${r.e}|${r.d}`);
  for (const part of chunks(snaps, 2000)) {
    s.push(db.prepare(
      `insert into fin_balance_snapshots (account_id, date, current, available, credit_limit)
       select a.id, ${x("d")}, ${x("cur")}, ${x("avail")}, ${x("lim")}
       from json_each(?2) j join fin_accounts a on a.connection_id = ?1 and a.external_id = ${x("e")} where true
       on conflict (account_id, date) do update set current=excluded.current, available=excluded.available,
         credit_limit=coalesce(excluded.credit_limit, fin_balance_snapshots.credit_limit)`,
    ).bind(connId, j(part)));
  }

  if (b.transactions) {
    const rows = dedupe(b.transactions.upsert, (t) => t.externalId);
    for (const part of chunks(rows, 700)) {
      s.push(db.prepare(
        `insert into fin_transactions (connection_id, external_id, account_id, date, authorized_date, amount, currency, description, merchant, logo_url, website,
           category_provider, category_detailed, is_transfer, pending, payment_channel, updated_at)
         select ?1, ${x("e")}, a.id, ${x("d")}, ${x("ad")}, ${x("amt")}, ${x("cur")}, ${x("desc")}, ${x("m")}, ${x("logo")}, ${x("web")},
           ${x("cat")}, ${x("catd")}, ${x("tr")}, ${x("pend")}, ${x("ch")}, ?3
         from json_each(?2) j join fin_accounts a on a.connection_id = ?1 and a.external_id = ${x("a")} where true
         on conflict (connection_id, external_id) do update set account_id=excluded.account_id, date=excluded.date, authorized_date=excluded.authorized_date,
           amount=excluded.amount, currency=excluded.currency, description=excluded.description, merchant=excluded.merchant, logo_url=excluded.logo_url,
           website=excluded.website, category_provider=excluded.category_provider, category_detailed=excluded.category_detailed,
           is_transfer=excluded.is_transfer, pending=excluded.pending, payment_channel=excluded.payment_channel, updated_at=excluded.updated_at`,
      ).bind(connId, j(part.map((t) => ({
        e: t.externalId, a: t.accountExternalId, d: t.date, ad: t.authorizedDate ?? null, amt: t.amount, cur: t.currency ?? null, desc: t.description,
        m: t.merchant ?? null, logo: t.logoUrl ?? null, web: t.website ?? null, cat: t.category ?? null, catd: t.categoryDetailed ?? null,
        tr: t.isTransfer ? 1 : 0, pend: t.pending ? 1 : 0, ch: t.paymentChannel ?? null,
      }))), stamp));
    }
    for (const part of chunks(b.transactions.removeExternalIds ?? [], 90)) {
      s.push(db.prepare(`delete from fin_transactions where connection_id = ?1 and external_id in (select value from json_each(?2))`).bind(connId, j(part)));
    }
  }

  if (b.securities?.length) {
    const uniq = dedupe(b.securities, (q) => q.externalId);
    s.push(db.prepare(
      `insert into fin_securities (provider, external_id, ticker, name, type, isin, cusip, close_price, close_price_as_of, currency, updated_at)
       select ?1, ${x("e")}, ${x("t")}, ${x("n")}, ${x("ty")}, ${x("isin")}, ${x("cusip")}, ${x("p")}, ${x("pd")}, ${x("cur")}, ?3 from json_each(?2) j where true
       on conflict (provider, external_id) do update set ticker=coalesce(excluded.ticker, ticker), name=coalesce(excluded.name, name),
         type=coalesce(excluded.type, type), close_price=coalesce(excluded.close_price, close_price),
         close_price_as_of=coalesce(excluded.close_price_as_of, close_price_as_of), updated_at=excluded.updated_at`,
    ).bind(provider, j(uniq.map((q) => ({ e: q.externalId, t: q.ticker ?? null, n: q.name ?? null, ty: q.type ?? null, isin: q.isin ?? null, cusip: q.cusip ?? null,
      p: q.closePrice ?? null, pd: q.closePriceAsOf ?? null, cur: q.currency ?? null }))), stamp));
  }

  if (b.holdings) {
    const invAccts = b.accounts.filter((a) => a.type === "investment").map((a) => a.externalId);
    if (invAccts.length) {
      s.push(db.prepare(
        `delete from fin_holding_snapshots where date = ?2 and account_id in (select id from fin_accounts where connection_id = ?1 and external_id in (select value from json_each(?3)))`,
      ).bind(connId, today, j(invAccts)));
    }
  }
  const holdRows = dedupe([...(b.holdingHistory ?? []), ...(b.holdings ?? []).map((h) => ({ ...h, date: today }))], (h) => `${h.accountExternalId}|${h.securityExternalId}|${h.date}`);
  for (const part of chunks(holdRows, 1500)) {
    s.push(db.prepare(
      `insert into fin_holding_snapshots (account_id, security_id, date, quantity, price, value, cost_basis, currency)
       select a.id, sec.id, ${x("d")}, ${x("q")}, ${x("p")}, ${x("v")}, ${x("cb")}, ${x("cur")}
       from json_each(?3) j
       join fin_accounts a on a.connection_id = ?1 and a.external_id = ${x("a")}
       join fin_securities sec on sec.provider = ?2 and sec.external_id = ${x("s")} where true
       on conflict (account_id, security_id, date) do update set quantity=excluded.quantity, price=excluded.price, value=excluded.value,
         cost_basis=excluded.cost_basis, currency=excluded.currency`,
    ).bind(connId, provider, j(part.map((h) => ({ a: h.accountExternalId, s: h.securityExternalId, d: h.date, q: h.quantity, p: h.price ?? null, v: h.value ?? null, cb: h.costBasis ?? null, cur: h.currency ?? null })))));
  }

  if (b.investmentTransactions?.length) {
    for (const part of chunks(dedupe(b.investmentTransactions, (t) => t.externalId), 700)) {
      s.push(db.prepare(
        `insert into fin_investment_transactions (connection_id, external_id, account_id, security_id, date, description, type, subtype, quantity, price, amount, fees, currency)
         select ?1, ${x("e")}, a.id, sec.id, ${x("d")}, ${x("desc")}, ${x("ty")}, ${x("st")}, ${x("q")}, ${x("p")}, ${x("amt")}, ${x("fees")}, ${x("cur")}
         from json_each(?3) j join fin_accounts a on a.connection_id = ?1 and a.external_id = ${x("a")}
         left join fin_securities sec on sec.provider = ?2 and sec.external_id = ${x("s")} where true
         on conflict (connection_id, external_id) do update set account_id=excluded.account_id, security_id=excluded.security_id, date=excluded.date,
           description=excluded.description, type=excluded.type, subtype=excluded.subtype, quantity=excluded.quantity, price=excluded.price, amount=excluded.amount, fees=excluded.fees`,
      ).bind(connId, provider, j(part.map((t) => ({ e: t.externalId, a: t.accountExternalId, s: t.securityExternalId ?? null, d: t.date, desc: t.description ?? null,
        ty: t.type ?? null, st: t.subtype ?? null, q: t.quantity ?? null, p: t.price ?? null, amt: t.amount ?? null, fees: t.fees ?? null, cur: t.currency ?? null })))));
    }
  }

  if (b.recurring) {
    s.push(db.prepare(`delete from fin_recurring_streams where connection_id = ?1`).bind(connId));
    if (b.recurring.length) {
      s.push(db.prepare(
        `insert into fin_recurring_streams (connection_id, external_id, account_id, direction, description, merchant, category, frequency, average_amount, last_amount,
           first_date, last_date, predicted_next_date, is_active, status, updated_at)
         select ?1, ${x("e")}, a.id, ${x("dir")}, ${x("desc")}, ${x("m")}, ${x("cat")}, ${x("f")}, ${x("avg")}, ${x("last")}, ${x("fd")}, ${x("ld")}, ${x("nd")}, ${x("act")}, ${x("st")}, ?3
         from json_each(?2) j left join fin_accounts a on a.connection_id = ?1 and a.external_id = ${x("a")} where true`,
      ).bind(connId, j(dedupe(b.recurring, (r) => r.externalId).map((r) => ({ e: r.externalId, a: r.accountExternalId ?? null, dir: r.direction, desc: r.description ?? null,
        m: r.merchant ?? null, cat: r.category ?? null, f: r.frequency ?? null, avg: r.averageAmount ?? null, last: r.lastAmount ?? null, fd: r.firstDate ?? null,
        ld: r.lastDate ?? null, nd: r.predictedNextDate ?? null, act: r.isActive === false ? 0 : 1, st: r.status ?? null }))), stamp));
    }
  }

  // Cursor last, in the same atomic batch: a failed apply never skips data.
  s.push(db.prepare(`update fin_connections set cursor = ?2, last_synced_at = ?3, status = 'ok', error = null where id = ?1`).bind(connId, j(b.cursor ?? null), stamp));
  return s;
}

/** D1 batch() is one implicit transaction: all statements commit or none do. */
export async function applyBatch(db: D1Database, connId: string, provider: string, b: SyncBatch, today: string) {
  const stmts = buildStatements(db, connId, provider, b, today);
  const res = await db.batch(stmts);
  return { statements: stmts.length, rowsWritten: res.reduce((t, r) => t + (r.meta?.rows_written ?? 0), 0), rowsRead: res.reduce((t, r) => t + (r.meta?.rows_read ?? 0), 0) };
}
