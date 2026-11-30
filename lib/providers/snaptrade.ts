// SnapTrade provider (https://docs.snaptrade.com): brokerage accounts, positions and activity through a
// free SnapTrade Personal account. Fetches and normalizes only; the sync core owns the database.
//
// Flow: the user creates a SnapTrade Personal account, links brokerages there (Dashboard -> Connections),
// creates a Personal API key (Dashboard -> API Key) and pastes the Client ID and Consumer Key here. The pair is the
// connection secret (the core encrypts it); we never log or return it.
//
// Facts verified from the docs and OpenAPI spec (https://docs.snaptrade.com/openapi.yaml), Nov 2026:
//  - Base URL https://api.snaptrade.com. Every request carries `clientId` and a Unix `timestamp` in the query string and
//    a `Signature` header: base64(HMAC-SHA256(consumerKey, canonicalJson({content, path, query}))). Keys are sorted at
//    every level, no whitespace. `content` is the parsed body or null; `path` has no query string; `query` is the raw
//    query string exactly as sent (https://docs.snaptrade.com/docs/request-signatures).
//  - Personal API keys identify the user: omit `userId` and `userSecret` and never register a user
//    (https://docs.snaptrade.com/docs/personal-api-key).
//  - GET /accounts/all -> { results: [{ kind: "investment" | "deposit" | ..., id, net_value: {amount, currency}, ... }] }
//  - GET /accounts/{id}/positions/all -> { results: [{ instrument: {kind, ...}, units, price, cost_basis (per unit),
//    currency, cash_equivalent }] }. Cash is NOT a position.
//  - GET /accounts/{id}/balances -> [{ currency: {code}, cash, buying_power }]. Money market funds are inside `cash` and
//    also appear as positions with cash_equivalent = true.
//  - GET /accounts/{id}/transactions (replaces the deprecated activities endpoint) -> { data: [Activity], pagination:
//    {offset, limit, total} }, limit <= 1000, optional startDate/endDate (YYYY-MM-DD). Activity.amount is already
//    "negative = cash out" (a BUY is negative, a SELL/dividend positive); units are positive for buys.
//  - Rate limits: 250 requests/min per client, and for Personal keys 10 requests/min per account on account-data
//    endpoints. HTTP 429 body: {"detail":"Request was throttled. Expected available in 7 seconds.", ...}.
//  - 401 = bad signature/credentials ({"detail":"Unable to verify signature sent","code":"1076"}); 402 = the brokerage
//    connection is disabled (code 3003).
//  - Transactions are cached by SnapTrade, updated once a day and delayed by a day.
import { sha256hex } from "../crypto";
import { ProviderError, type AccountIn, type HoldingIn, type InvTxIn, type Provider, type SecurityIn, type SyncBatch } from "./types";
import { createHmac } from "node:crypto";

export const SNAPTRADE_BASE = "https://api.snaptrade.com";
const TIMEOUT_MS = 30_000;
const OVERLAP_DAYS = 7;          // re-fetch this far before the last successful activity sync
const PAGE_LIMIT = 1000;         // the API maximum
const MAX_PAGES = 100;

type Creds = { clientId: string; consumerKey: string };
type Cursor = { activity?: Record<string, string> } | null;

// ---------- request signing ----------

/** Canonical JSON: object keys sorted at every level, no whitespace. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
}

/** base64(HMAC-SHA256(consumerKey, canonicalJson({content, path, query}))). `query` is the raw query string, no "?". */
export function signRequest(consumerKey: string, path: string, query: string, content: unknown = null): string {
  return createHmac("sha256", consumerKey).update(canonicalJson({ content: content ?? null, path, query }), "utf8").digest("base64");
}

// RFC 3986 encoding: encodeURIComponent leaves !'()* alone, which URL parsers may rewrite; escape them so the
// signed query string is byte-identical to what goes on the wire.
const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());

export const _internals = { nowSeconds: () => Math.floor(Date.now() / 1000) };

/** Build the URL and headers for a signed GET. Exported for tests. */
export function signedGet(creds: Creds, path: string, params: Record<string, string | number> = {}, timestamp = _internals.nowSeconds()) {
  const query = [["clientId", creds.clientId], ["timestamp", String(timestamp)], ...Object.entries(params).map(([k, v]) => [k, String(v)])]
    .map(([k, v]) => `${enc(k)}=${enc(v)}`).join("&");
  return {
    url: `${SNAPTRADE_BASE}${path}?${query}`,
    headers: { Signature: signRequest(creds.consumerKey, path, query), Accept: "application/json" },
  };
}

// ---------- HTTP ----------

const clean = (s: unknown) => String(s ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 300);

const AUTH_HINT = "SnapTrade rejected your API credentials. In the SnapTrade dashboard open API Key, check the Client ID and Consumer Key, and paste them again in Settings → Data sources. (If they are right, check that this server's clock is accurate.)";

async function snapGet<T>(creds: Creds, path: string, params: Record<string, string | number> = {}): Promise<T> {
  const { url, headers } = signedGet(creds, path, params);
  let res: Response;
  try {
    res = await fetch(url, { headers, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    throw new ProviderError(`Couldn't reach SnapTrade: ${clean((e as Error).message)}`, "NETWORK");
  }
  const text = await res.text();
  let body: Record<string, unknown> | null = null;
  try { body = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  const detail = clean((body as { detail?: unknown; default_detail?: unknown; message?: unknown } | null)?.detail
    ?? (body as { default_detail?: unknown } | null)?.default_detail ?? (body as { message?: unknown } | null)?.message);
  if (res.status === 401) throw new ProviderError(`SnapTrade rejected the credentials (HTTP 401${detail ? `: ${detail}` : ""}).`, "AUTH", true, AUTH_HINT);
  if (res.status === 402) throw new ProviderError(detail || "The brokerage connection is disabled.", "DISABLED");
  if (res.status === 429) {
    throw new ProviderError(`SnapTrade rate limit reached${detail ? ` (${detail})` : ""}. OpenBursar will try again at the next sync; avoid pressing Sync now repeatedly.`, "RATE_LIMIT");
  }
  if (!res.ok) throw new ProviderError(`SnapTrade returned HTTP ${res.status}${detail ? `: ${detail}` : ""}.`, res.status === 404 ? "NOT_FOUND" : "HTTP");
  if (body === null) throw new ProviderError("SnapTrade returned something that isn't JSON.", "BAD_RESPONSE");
  return body as T;
}

// ---------- types (subset of the documented schemas) ----------

type Instrument = {
  kind?: string; id?: string; symbol?: string; raw_symbol?: string; currency?: string | null; code?: string;
  option_type?: string; strike_price?: string; expiration_date?: string; multiplier?: string | null;
  underlying?: { symbol?: string };
};
type SnapAccount = {
  kind?: string; id: string; display_name?: string | null; masked_account_number?: string; raw_type?: string | null;
  status?: string; is_paper?: boolean; net_value?: { amount?: number | string | null; currency?: string | null } | null;
  [k: string]: unknown;
};
type SnapPosition = { instrument?: Instrument; units?: string | number | null; price?: string | number | null; cost_basis?: string | number | null; currency?: string | null; cash_equivalent?: boolean };
type SnapBalance = { currency?: { code?: string } | string | null; cash?: number | string | null };
type SnapActivity = {
  transaction_id?: string | null; type?: string; date?: string; description?: string | null; instrument?: Instrument | null;
  priced_in?: Instrument | null; amount?: string | number | null; price?: string | number | null; units?: string | number | null;
  fee?: string | number | null;
};

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};
const round = (n: number, d = 4) => Math.round(n * 10 ** d) / 10 ** d;
const cur = (c?: string | null) => (c && /^[A-Za-z]{3,10}$/.test(c) ? c.toUpperCase() : null);

// ---------- normalization ----------

const SECURITY_TYPE: Record<string, string> = {
  stock: "equity", preferred_stock: "equity", adr: "equity", cef: "equity", etf: "etf", mutualfund: "mutual fund",
  bond: "fixed income", cash: "cash", crypto: "cryptocurrency",
  option: "derivative", future: "derivative", future_option: "derivative", cfd: "derivative",
  tokenized_asset: "other", other: "other",
};
export const securityType = (kind?: string) => SECURITY_TYPE[kind ?? ""] ?? "other";

/** Multiplier for option contracts (price and cost basis are per share). Other kinds are 1. */
const multiplier = (i?: Instrument) => (i?.kind === "option" ? num(i.multiplier) ?? 100 : 1);

export function cashSecurityId(code: string) { return `CUR:${code.toUpperCase()}`; }

export function securityIn(i: Instrument, closePrice?: number | null, asOf?: string | null): SecurityIn | null {
  if (i.kind === "cash") {
    const code = cur(i.code);
    return code ? { externalId: cashSecurityId(code), ticker: cashSecurityId(code), name: `Cash (${code})`, type: "cash", currency: code, closePrice: 1 } : null;
  }
  if (!i.id) return null;
  const ticker = i.symbol ?? i.raw_symbol ?? null;
  // The instrument schemas carry no company name; fall back to what we have (the ticker or a readable option label).
  const name = i.kind === "option"
    ? [i.underlying?.symbol, i.expiration_date, i.strike_price, i.option_type].filter(Boolean).join(" ") || ticker
    : ticker;
  return { externalId: i.id, ticker, name, type: securityType(i.kind), currency: cur(i.currency), closePrice: closePrice ?? null, closePriceAsOf: asOf ?? null };
}

export function positionIn(accountId: string, p: SnapPosition, fallbackCurrency: string | null, asOf?: string | null): { security: SecurityIn; holding: HoldingIn } | null {
  const i = p.instrument;
  const units = num(p.units);
  if (!i || units === null) return null;
  const price = num(p.price);
  const mult = multiplier(i);
  const security = securityIn(i, price, asOf);
  if (!security) return null;
  const basisPerUnit = num(p.cost_basis);
  return {
    security,
    holding: {
      accountExternalId: accountId, securityExternalId: security.externalId, quantity: units, price,
      value: price === null ? null : round(units * price * mult, 4),
      costBasis: basisPerUnit === null ? null : round(units * basisPerUnit * mult, 4),
      currency: cur(p.currency) ?? cur(i.currency) ?? fallbackCurrency,
    },
  };
}

/**
 * Cash as holdings, one per currency, so allocation adds up. `cash` already includes money market funds that the
 * positions endpoint also lists with cash_equivalent = true, so subtract those to avoid counting them twice.
 */
export function cashHoldings(accountId: string, balances: SnapBalance[], positions: SnapPosition[], fallbackCurrency: string | null): { securities: SecurityIn[]; holdings: HoldingIn[] } {
  const securities: SecurityIn[] = [], holdings: HoldingIn[] = [];
  const equivalent = new Map<string, number>();
  for (const p of positions) {
    if (!p.cash_equivalent) continue;
    const c = cur(p.currency) ?? cur(p.instrument?.currency) ?? fallbackCurrency ?? "USD";
    const v = (num(p.units) ?? 0) * (num(p.price) ?? 0);
    equivalent.set(c, (equivalent.get(c) ?? 0) + v);
  }
  for (const b of balances) {
    const code = cur(typeof b.currency === "string" ? b.currency : b.currency?.code) ?? fallbackCurrency;
    const cash = num(b.cash);
    if (!code || cash === null) continue;
    const residual = round(cash - (equivalent.get(code) ?? 0), 2);
    if (residual === 0) continue;
    const id = cashSecurityId(code);
    securities.push({ externalId: id, ticker: id, name: `Cash (${code})`, type: "cash", currency: code, closePrice: 1 });
    holdings.push({ accountExternalId: accountId, securityExternalId: id, quantity: residual, price: 1, value: residual, costBasis: residual, currency: code });
  }
  return { securities, holdings };
}

/** SnapTrade activity type -> our (type, subtype). Types follow Plaid's: buy, sell, cash, fee, transfer, other. */
export function activityType(raw: string | undefined): { type: string; subtype: string } {
  const t = (raw ?? "").toUpperCase();
  switch (t) {
    case "BUY": case "BUY_TO_OPEN": case "BUY_TO_CLOSE": return { type: "buy", subtype: t === "BUY" ? "buy" : t.toLowerCase().replace(/_/g, " ") };
    case "SELL": case "SELL_TO_OPEN": case "SELL_TO_CLOSE": return { type: "sell", subtype: t === "SELL" ? "sell" : t.toLowerCase().replace(/_/g, " ") };
    case "REI": return { type: "buy", subtype: "dividend reinvestment" };
    case "DIVIDEND": case "STOCK_DIVIDEND": return { type: "cash", subtype: "dividend" };
    case "SUBSTITUTE_DIVIDEND": return { type: "cash", subtype: "dividend" };
    case "CAPITAL_GAINS_LONG": return { type: "cash", subtype: "long-term capital gain" };
    case "CAPITAL_GAINS_SHORT": return { type: "cash", subtype: "short-term capital gain" };
    case "INTEREST": return { type: "cash", subtype: "interest" };
    case "CONTRIBUTION": return { type: "cash", subtype: "contribution" };
    case "WITHDRAWAL": return { type: "cash", subtype: "withdrawal" };
    case "FEE": return { type: "fee", subtype: "fee" };
    case "TAX": return { type: "fee", subtype: "tax" };
    case "TRANSFER": return { type: "transfer", subtype: "transfer" };
    case "SPLIT": return { type: "other", subtype: "split" };
    case "OPTIONEXPIRATION": return { type: "other", subtype: "option expiration" };
    case "OPTIONASSIGNMENT": return { type: "other", subtype: "option assignment" };
    case "OPTIONEXERCISE": return { type: "other", subtype: "option exercise" };
    default: return { type: "other", subtype: t ? t.toLowerCase().replace(/_/g, " ") : "other" };
  }
}

/** Activities may lack a transaction_id; derive a stable id from the fields (plus an occurrence counter for identical rows). */
export function activityIn(accountId: string, a: SnapActivity, seen: Map<string, number>): { tx: InvTxIn; security: SecurityIn | null } | null {
  const date = typeof a.date === "string" ? a.date.slice(0, 10) : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const amount = num(a.amount);
  const units = num(a.units);
  let id: string;
  if (a.transaction_id) {
    id = `${accountId}:${a.transaction_id}`;
  } else {
    const base = sha256hex([accountId, a.date, a.type, a.instrument?.id ?? a.instrument?.symbol ?? "", a.amount, a.units, a.price, a.description].join("|")).slice(0, 24);
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    id = `${accountId}:h${base}${n > 1 ? `-${n}` : ""}`;
  }
  const security = a.instrument && a.instrument.kind !== "cash" ? securityIn(a.instrument) : null;
  const { type, subtype } = activityType(a.type);
  const fee = num(a.fee);
  const pi = a.priced_in;
  return {
    security,
    tx: {
      externalId: id, accountExternalId: accountId, securityExternalId: security?.externalId ?? null, date,
      description: clean(a.description) || clean(a.type) || null, type, subtype,
      quantity: units === null || units === 0 ? null : units, price: num(a.price),
      amount, fees: fee === null ? null : Math.abs(fee),
      currency: cur(pi?.code) ?? cur(pi?.symbol) ?? null,
    },
  };
}

const addDays = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400_000).toISOString().slice(0, 10);

// ---------- credentials ----------

function parseCreds(secret: string | null | undefined): Creds {
  const missing = () => new ProviderError("This connection has no SnapTrade credentials.", "NO_SECRET", true,
    "SnapTrade credentials are missing. Paste your Client ID and Consumer Key in Settings → Data sources → SnapTrade.");
  if (!secret) throw missing();
  try {
    const j = JSON.parse(secret) as Partial<Creds>;
    if (typeof j.clientId === "string" && typeof j.consumerKey === "string" && j.clientId && j.consumerKey) return { clientId: j.clientId, consumerKey: j.consumerKey };
  } catch { /* fall through */ }
  throw missing();
}

function credsFromPayload(payload: Record<string, unknown>): Creds {
  const clientId = typeof payload.client_id === "string" ? payload.client_id.trim() : "";
  const consumerKey = typeof payload.consumer_key === "string" ? payload.consumer_key.trim() : "";
  if (!clientId || !consumerKey) throw new ProviderError("Enter both the Client ID and the Consumer Key.", "BAD_CREDENTIALS");
  // Printable ASCII without whitespace: the values go into a URL and a signature.
  if (!/^[\x21-\x7e]{1,200}$/.test(clientId) || !/^[\x21-\x7e]{1,300}$/.test(consumerKey)) {
    throw new ProviderError("Those don't look like SnapTrade credentials.", "BAD_CREDENTIALS", false,
      "Those don't look like SnapTrade credentials. Copy the Client ID and Consumer Key from the API Key page of your SnapTrade dashboard, without spaces or quotes.");
  }
  return { clientId, consumerKey };
}

async function listAccounts(creds: Creds): Promise<SnapAccount[]> {
  const body = await snapGet<{ results?: SnapAccount[] } | SnapAccount[]>(creds, "/accounts/all");
  const list = Array.isArray(body) ? body : body.results;
  if (!Array.isArray(list)) throw new ProviderError("SnapTrade returned an unexpected account list.", "BAD_RESPONSE");
  return list;
}

// ---------- provider ----------

export const snaptradeProvider: Provider<Record<string, never>> = {
  id: "snaptrade",
  name: "SnapTrade",
  description: "Brokerage accounts, holdings and investment activity through a free SnapTrade Personal account. No app approval needed.",
  capabilities: { transactions: false, holdings: true, webhooks: false },
  connect: { kind: "token" },

  async complete(_ctx, payload) {
    const creds = credsFromPayload(payload);
    await listAccounts(creds); // a real, signed call: throws AUTH for bad credentials
    return { externalId: sha256hex(`snaptrade|${creds.clientId}`).slice(0, 32), institution: "SnapTrade", secret: JSON.stringify(creds) };
  },

  async sync(ctx, conn) {
    const creds = parseCreds(conn.secret);
    const cursor = (conn.cursor ?? null) as Cursor;
    const warnings: string[] = [];
    let reauth = false;

    const snapAccounts = await listAccounts(creds);
    const investment = snapAccounts.filter((a) => a.kind === "investment" && !a.is_paper && a.status !== "closed" && a.status !== "archived" && /^[\w-]+$/.test(String(a.id)));
    if (!investment.length) warnings.push("SnapTrade has no investment accounts for this API key yet. Link a brokerage in your SnapTrade dashboard, then press Sync now.");

    const accounts: AccountIn[] = [];
    const securities = new Map<string, SecurityIn>();
    const holdings: HoldingIn[] = [];
    const invTx: InvTxIn[] = [];
    const nextActivity: Record<string, string> = {};

    // Rate-limit and auth errors end the sync; everything else is a per-account warning.
    const attempt = async <T>(label: string, fn: () => Promise<T>): Promise<T | undefined> => {
      try {
        return await fn();
      } catch (e) {
        if (!(e instanceof ProviderError) || e.code === "AUTH" || e.code === "RATE_LIMIT") throw e;
        if (e.code === "DISABLED") reauth = true;
        warnings.push(`${label}: ${e.message}${e.code === "DISABLED" ? " Reconnect this brokerage in your SnapTrade dashboard." : ""}`);
        return undefined;
      }
    };

    for (const sa of investment) {
      const id = String(sa.id);
      const name = clean(sa.display_name) || clean(sa.raw_type) || "Brokerage account";
      const label = name;
      const q = encodeURIComponent(id);

      const positionsRes = await attempt(`${label} (holdings)`, () => snapGet<{ results?: SnapPosition[]; data_freshness?: { as_of?: string } }>(creds, `/accounts/${q}/positions/all`));
      const balances = await attempt(`${label} (balances)`, () => snapGet<SnapBalance[]>(creds, `/accounts/${q}/balances`));
      if (!positionsRes || !balances) continue; // keep the last good data for this account rather than overwrite it with a partial picture

      const acctCurrency = cur(sa.net_value?.currency);
      const asOf = positionsRes.data_freshness?.as_of?.slice(0, 10) ?? null;
      const positions = positionsRes.results ?? [];
      const accHoldings: HoldingIn[] = [];
      for (const p of positions) {
        const m = positionIn(id, p, acctCurrency, asOf);
        if (!m) continue;
        securities.set(m.security.externalId, m.security);
        accHoldings.push(m.holding);
      }
      const cash = cashHoldings(id, Array.isArray(balances) ? balances : [], positions, acctCurrency);
      for (const s of cash.securities) securities.set(s.externalId, s);
      accHoldings.push(...cash.holdings);
      holdings.push(...accHoldings);

      const computed = round(accHoldings.reduce((t, h) => t + (h.value ?? 0), 0), 2);
      const reported = num(sa.net_value?.amount);
      const sameCurrency = accHoldings.every((h) => !h.currency || !acctCurrency || h.currency === acctCurrency);
      if (reported !== null && sameCurrency && Math.abs(reported - computed) > Math.max(5, Math.abs(reported) * 0.01)) {
        warnings.push(`${label}: positions plus cash add up to ${computed}, but SnapTrade reports a total of ${reported}. Some holdings may be missing or priced differently.`);
      }
      const mask = String(sa.masked_account_number ?? "").replace(/[^A-Za-z0-9]/g, "").slice(-4);
      accounts.push({
        externalId: id, name, officialName: clean(sa.raw_type) || null, mask: mask || null, type: "investment",
        subtype: clean(sa.raw_type).toLowerCase() || null, currency: acctCurrency,
        current: reported ?? computed, available: null, limit: null, raw: sa,
      });

      // Activity: everything the first time (the API returns the brokerage's full cached history), then a rolling window.
      const since = cursor?.activity?.[id];
      const start = since ? addDays(since, -OVERLAP_DAYS) : null;
      const rows = await attempt(`${label} (activity)`, async () => {
        const out: SnapActivity[] = [];
        for (let offset = 0, page = 0; page < MAX_PAGES; page++) {
          const res = await snapGet<{ data?: SnapActivity[]; pagination?: { total?: number } }>(creds, `/accounts/${q}/transactions`, {
            limit: PAGE_LIMIT, offset, ...(start ? { startDate: start } : {}),
          });
          const data = res.data ?? [];
          out.push(...data);
          offset += data.length;
          if (!data.length || offset >= (res.pagination?.total ?? 0)) break;
        }
        return out;
      });
      if (rows) {
        const seen = new Map<string, number>();
        for (const a of rows) {
          const m = activityIn(id, a, seen);
          if (!m) continue;
          if (m.security && !securities.has(m.security.externalId)) securities.set(m.security.externalId, m.security);
          invTx.push(m.tx);
        }
        nextActivity[id] = ctx.today;
      } else if (since) {
        nextActivity[id] = since; // failed: retry the same window next time
      }
    }

    // Carry forward cursor entries for accounts we couldn't look at this time.
    for (const [id, d] of Object.entries(cursor?.activity ?? {})) nextActivity[id] ??= d;

    const batch: SyncBatch = {
      accounts, securities: [...securities.values()], holdings, investmentTransactions: invTx,
      cursor: { activity: nextActivity } satisfies Cursor,
      status: reauth ? "needs_reauth" : "ok",
      warnings,
    };
    return batch;
  },

  // SnapTrade's DELETE /connection/{id} would remove the user's brokerage link and its data from SnapTrade itself, and
  // there is no endpoint that revokes an API key. So this is deliberately a no-op: the user revokes the key on the
  // API Key page of the SnapTrade dashboard (see docs/snaptrade.md).
  async disconnect() {},
};
