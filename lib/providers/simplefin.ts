// SimpleFIN provider (https://www.simplefin.org/protocol.html), usually via the SimpleFIN Bridge.
// Fetches and normalizes only; the sync core owns the database.
//
// Flow: the user pastes a Setup Token (base64 of a claim URL). We POST to the claim URL and get back an
// Access URL with basic-auth credentials baked in (https://user:pass@host/simplefin). That URL is the
// connection secret (the core encrypts it); we never log or return it.
//
// Facts verified against the live Bridge (beta-bridge.simplefin.org) in Nov 2026:
//  - The Bridge still speaks protocol v1 (`GET /info` -> {"versions":["1.0"]}): `errors` is an array of
//    strings and each account carries an `org` object. The v2 draft uses `errlist` + `connections`.
//    We send no `version` param and parse both shapes.
//  - amount: positive = deposit, negative = withdrawal. That already matches our convention.
//  - Transaction ids are unique only within an account, so external ids are `${accountId}:${txId}`.
//  - History: ranges over 90 days are capped; ranges over 45 days draw a "recommended range" notice. We fetch
//    in windows of at most 44 days. Without `start-date` the server returns only yesterday onward.
//  - Pending transactions are excluded unless `pending=1`; their `posted` may be 0.
import { sha256hex } from "../crypto";
import { ProviderError, type AccountIn, type HoldingIn, type Provider, type SecurityIn, type SyncBatch, type TxIn } from "./types";

type Cursor = { lastStart?: number; pending?: { id: string; date: string }[] } | null;

const DAY = 86400;
const MAX_HISTORY_DAYS = 89;   // the Bridge caps at 90; stay one day inside
const WINDOW_DAYS = 44;        // the Bridge's "recommended range" is 45 days
const OVERLAP_DAYS = 7;        // re-fetch this far before the last sync to catch late-posting transactions
const TIMEOUT_MS = 30_000;

type SfTx = {
  id: string; posted: number; amount: string | number; description: string;
  transacted_at?: number; pending?: boolean; payee?: string; memo?: string; extra?: Record<string, unknown>;
};
/** Undocumented in the protocol spec; field names seen on the public demo and in third-party code (work/simplefin-holdings.md). */
export type SfHolding = {
  id?: string; created?: number; currency?: string; description?: string; symbol?: string;
  shares?: string | number; market_value?: string | number; cost_basis?: string | number; purchase_price?: string | number;
};
export type SfAccount = {
  id: string; name: string; currency?: string; balance: string | number; "available-balance"?: string | number | null;
  "balance-date"?: number; transactions?: SfTx[]; holdings?: SfHolding[]; org?: { name?: string; domain?: string }; conn_id?: string;
};
type SfSet = {
  errors?: unknown[]; errlist?: { code?: string; msg?: string; conn_id?: string; account_id?: string }[];
  connections?: { conn_id: string; name?: string }[]; accounts?: SfAccount[];
};

const unixToDate = (s: number) => new Date(s * 1000).toISOString().slice(0, 10);
const dateToUnix = (d: string) => Math.floor(Date.parse(d + "T00:00:00Z") / 1000);
const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};
/** Server messages are shown to the user: strip control characters and cap the length. */
const clean = (s: unknown) => String(s ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 300);

// ---------- URL handling ----------

/** Only public https hosts: the claim URL comes from user input and we POST to it from the server. */
function assertSafeUrl(u: URL, what: string) {
  const h = u.hostname.toLowerCase();
  const privateHost = h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")
    || /^\[?(::1?|fe80:|fc|fd)/i.test(h) || /^(127|10|0)\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)
    || /^172\.(1[6-9]|2\d|3[01])\./.test(h);
  if (u.protocol !== "https:" || privateHost) {
    throw new ProviderError(`The ${what} must be a public https URL.`, "BAD_TOKEN");
  }
}

function decodeSetupToken(token: string): URL {
  const compact = token.replace(/\s+/g, "");
  const bad = () => new ProviderError("That doesn't look like a SimpleFIN setup token.", "BAD_TOKEN", false,
    "That doesn't look like a SimpleFIN setup token. Copy the whole token from the SimpleFIN Bridge (a long string of letters and numbers), without the quotes.");
  if (!compact || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(compact)) throw bad();
  let claim: URL;
  try {
    claim = new URL(Buffer.from(compact.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8").trim());
  } catch {
    throw bad();
  }
  if (claim.username || claim.password) throw bad();
  assertSafeUrl(claim, "claim URL");
  return claim;
}

/** POST with manual redirect handling (a 302 would otherwise turn the POST into a GET). https only, 3 hops max. */
async function postFollowing(url: URL): Promise<Response> {
  let cur = url;
  for (let hop = 0; hop < 4; hop++) {
    const res = await fetch(cur, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
    const loc = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && loc) {
      cur = new URL(loc, cur);
      assertSafeUrl(cur, "claim URL");
      continue;
    }
    return res;
  }
  throw new ProviderError("SimpleFIN redirected too many times while claiming the token.");
}

type Access = { origin: string; basePath: string; auth: string; host: string; username: string };
function parseAccessUrl(secret: string | null | undefined): Access {
  if (!secret) throw new ProviderError("This connection has no SimpleFIN access URL.", "NO_SECRET", true,
    "SimpleFIN access is missing. Create a new setup token and paste it in Settings → Data sources.");
  const u = new URL(secret);
  assertSafeUrl(u, "access URL");
  const username = decodeURIComponent(u.username);
  return {
    origin: u.origin, basePath: u.pathname.replace(/\/+$/, ""), host: u.host, username,
    auth: "Basic " + Buffer.from(`${username}:${decodeURIComponent(u.password)}`).toString("base64"),
  };
}

const REVOKED_HINT = "SimpleFIN access was revoked or is no longer valid. Create a new setup token at beta-bridge.simplefin.org and paste it in Settings → Data sources.";

async function getAccounts(a: Access, params: Record<string, string>): Promise<SfSet> {
  const url = new URL(`${a.origin}${a.basePath}/accounts`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = await fetch(url, { headers: { Authorization: a.auth, Accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (res.status === 401 || res.status === 403) throw new ProviderError(`SimpleFIN rejected the access URL (HTTP ${res.status}).`, "AUTH", true, REVOKED_HINT);
  if (res.status === 402) throw new ProviderError("SimpleFIN says payment is required.", "PAYMENT", false,
    "SimpleFIN says payment is required. Check that your SimpleFIN Bridge subscription is active.");
  if (res.status === 429) throw new ProviderError("SimpleFIN rate limit reached.", "RATE_LIMIT", false,
    "SimpleFIN is rate limiting requests. OpenBursar will try again at the next sync.");
  if (!res.ok) throw new ProviderError(`SimpleFIN returned HTTP ${res.status}.`, "HTTP");
  try {
    return (await res.json()) as SfSet;
  } catch {
    throw new ProviderError("SimpleFIN returned something that isn't JSON.", "BAD_RESPONSE");
  }
}

// ---------- normalization ----------

/**
 * SimpleFIN has no account type. Heuristic, in order:
 *  1. Name says card (but not debit) -> credit; mortgage/loan/line of credit -> loan; brokerage/IRA/401k/etc. or the
 *     server sent `holdings` -> investment; checking/savings/money market -> depository.
 *  2. No hint in the name: a negative balance -> credit, otherwise depository.
 * An overdrawn account with an unrecognizable name will look like a credit card; hiding it from Settings or
 * renaming it at the bank is the workaround. (A rules/override UI for account type is future work.)
 */
export function inferType(name: string, balance: number | null, hasHoldings = false): { type: string; subtype: string | null } {
  const n = name.toLowerCase();
  if (/\bdebit\b/.test(n)) return { type: "depository", subtype: "checking" };
  if (/\b(credit card|card|visa|mastercard|amex|american express|discover)\b/.test(n)) return { type: "credit", subtype: "credit card" };
  if (/\b(mortgage|heloc|line of credit|(auto|student|personal|home equity) loan|loan)\b/.test(n)) return { type: "loan", subtype: /mortgage/.test(n) ? "mortgage" : null };
  if (hasHoldings || /\b(brokerage|invest\w*|ira|roth|401\(?k\)?|403\(?b\)?|403b|401k|hsa|stock|retirement|529)\b/.test(n)) return { type: "investment", subtype: null };
  if (/\b(checking|savings|money market|deposit|cd)\b/.test(n)) {
    return { type: "depository", subtype: /saving/.test(n) ? "savings" : /checking/.test(n) ? "checking" : null };
  }
  return { type: balance !== null && balance < 0 ? "credit" : "depository", subtype: null };
}

const cur = (c?: string) => (c && /^[A-Za-z]{3}$/.test(c) ? c.toUpperCase() : null); // custom currencies are URLs

function accountIn(a: SfAccount): AccountIn {
  const bal = num(a.balance);
  const avail = num(a["available-balance"]);
  const { type, subtype } = inferType(a.name, bal, !!a.holdings?.length);
  // Core convention (Plaid's): credit/loan balances are POSITIVE amounts owed. SimpleFIN reports owed as negative.
  const flip = type === "credit" || type === "loan";
  const { transactions: _tx, ...raw } = a; // eslint-disable-line @typescript-eslint/no-unused-vars
  return {
    externalId: String(a.id), name: a.name, officialName: null, mask: null, type, subtype, currency: cur(a.currency),
    current: bal === null ? null : flip ? -bal : bal,
    available: avail,
    limit: null,
    raw,
  };
}

/** Stable security id: SYMBOL:CUR, or (no symbol) a hash of the description. Never the per-lot holding id. */
function securityKey(h: SfHolding, accountCurrency: string | null): { key: string; ticker: string | null; currency: string | null } | null {
  const ticker = clean(h.symbol).toUpperCase() || null;
  const currency = cur(h.currency) ?? accountCurrency;
  const desc = clean(h.description);
  if (ticker) return { key: `${ticker}:${currency ?? ""}`, ticker, currency };
  if (!desc) return null;
  return { key: `desc:${sha256hex(`${desc.toLowerCase()}|${currency ?? ""}`).slice(0, 24)}`, ticker: null, currency };
}

/**
 * Map the `holdings` array some brokerages return. Returns undefined when no account has any (behavior unchanged).
 * Several lots of one security in one account are summed. cost_basis and market_value are totals for the position.
 */
export function mapHoldings(accounts: SfAccount[]): { securities: SecurityIn[]; holdings: HoldingIn[] } | undefined {
  if (!accounts.some((a) => a.holdings?.length)) return undefined;
  const securities = new Map<string, SecurityIn>();
  const positions = new Map<string, HoldingIn>();
  for (const a of accounts) {
    const acctCur = cur(a.currency);
    for (const h of a.holdings ?? []) {
      const k = securityKey(h, acctCur);
      if (!k) continue;
      const shares = num(h.shares), value = num(h.market_value), basis = num(h.cost_basis);
      if (shares === null && value === null) continue;
      const name = clean(h.description) || k.ticker;
      const prev = securities.get(k.key);
      securities.set(k.key, { externalId: k.key, ticker: k.ticker, name: prev?.name ?? name, type: null, currency: k.currency });
      const pk = `${a.id}|${k.key}`;
      const p = positions.get(pk);
      const add = (x: number | null | undefined, y: number | null) => (x == null && y === null ? null : (x ?? 0) + (y ?? 0));
      const q = add(p?.quantity, shares), v = add(p?.value, value);
      positions.set(pk, {
        accountExternalId: String(a.id), securityExternalId: k.key, quantity: q, value: v,
        price: q && v !== null ? v / q : null, costBasis: add(p?.costBasis, basis), currency: k.currency,
      });
    }
  }
  return { securities: [...securities.values()], holdings: [...positions.values()] };
}

function txIn(accountId: string, currency: string | null, t: SfTx, today: string): TxIn | null {
  const amount = num(t.amount);
  if (amount === null) return null;
  const posted = num(t.posted) ?? 0;
  const transacted = num(t.transacted_at);
  const pending = t.pending === true;
  const date = posted > 0 ? unixToDate(posted) : transacted ? unixToDate(transacted) : today;
  const authorized = transacted && transacted > 0 ? unixToDate(transacted) : null;
  const extra = t.extra ?? {};
  const payee = clean(t.payee ?? extra.payee);
  return {
    externalId: `${accountId}:${t.id}`, accountExternalId: accountId, date, authorizedDate: authorized && authorized !== date ? authorized : null,
    amount, currency, description: clean(t.description) || payee || "Transaction", merchant: payee || null,
    category: null, categoryDetailed: null, isTransfer: false, pending, paymentChannel: null, raw: t,
  };
}

/** Server messages from either protocol version. Returns user-facing text and whether any means "sign in again". */
function serverMessages(set: SfSet): { warnings: string[]; reauth: boolean } {
  const warnings: string[] = [];
  let reauth = false;
  for (const e of set.errlist ?? []) {
    if (/^(con|gen)\.auth/.test(e.code ?? "")) reauth = true;
    warnings.push(clean(e.msg) || clean(e.code));
  }
  for (const e of set.errors ?? []) {
    const m = clean(typeof e === "string" ? e : (e as { msg?: string })?.msg ?? JSON.stringify(e));
    // Informational notices about the requested date range aren't problems.
    if (/date range exceeds/i.test(m)) continue;
    if (/authenticat|re-?auth|sign.?in|log.?in|credential|password/i.test(m)) reauth = true;
    warnings.push(m);
  }
  return { warnings: warnings.filter(Boolean), reauth };
}

/** Split [start, end] into windows of at most WINDOW_DAYS. `to` is exclusive; the last window is open-ended. */
function windows(start: number, now: number): { from: number; to?: number }[] {
  const out: { from: number; to?: number }[] = [];
  for (let from = start; ; from += WINDOW_DAYS * DAY) {
    if (now - from <= WINDOW_DAYS * DAY) { out.push({ from }); break; }
    out.push({ from, to: from + WINDOW_DAYS * DAY });
  }
  return out;
}

// ---------- provider ----------

export const simplefinProvider: Provider<Record<string, never>> = {
  id: "simplefin",
  name: "SimpleFIN",
  description: "Bank, card and brokerage balances and transactions (plus holdings for some brokerages) through the SimpleFIN Bridge ($15/year). No app approval needed.",
  capabilities: { transactions: true, holdings: true, webhooks: false, historyDays: 90 },
  connect: { kind: "token" },
  fields: [{ key: "setup_token", label: "Setup token", required: true, multiline: true,
    help: "Paste the whole token. It's used once to get access, then stored encrypted." }],

  async complete(_ctx, payload) {
    const token = typeof payload.setup_token === "string" ? payload.setup_token : "";
    const claim = decodeSetupToken(token);
    let res: Response;
    try {
      res = await postFollowing(claim);
    } catch (e) {
      if (e instanceof ProviderError) throw e;
      throw new ProviderError(`Couldn't reach ${claim.host}: ${(e as Error).message}`, "NETWORK");
    }
    if (res.status === 403) {
      throw new ProviderError("SimpleFIN refused the token (HTTP 403).", "CLAIM_REFUSED", false,
        "SimpleFIN says that token doesn't exist or was already used. If you didn't use it yourself, it may be compromised: disable it on the SimpleFIN Bridge and create a new one.");
    }
    if (!res.ok) throw new ProviderError(`SimpleFIN returned HTTP ${res.status} when claiming the token.`, "HTTP");
    const accessUrl = (await res.text()).trim();
    let a: Access;
    try {
      const u = new URL(accessUrl);
      if (!u.username) throw new Error("no credentials");
      a = parseAccessUrl(accessUrl);
    } catch {
      throw new ProviderError("SimpleFIN didn't return a valid access URL.", "BAD_RESPONSE");
    }
    return { externalId: sha256hex(`${a.host}|${a.username}`).slice(0, 32), institution: "SimpleFIN", secret: accessUrl };
  },

  async sync(ctx, conn) {
    const access = parseAccessUrl(conn.secret);
    const cursor = (conn.cursor ?? null) as Cursor;
    const now = Math.floor(Date.now() / 1000);
    const floor = now - MAX_HISTORY_DAYS * DAY;
    const start = Math.max(floor, cursor?.lastStart ? cursor.lastStart - OVERLAP_DAYS * DAY : floor);

    // Oldest window first so the newest response supplies the balances.
    let latest: SfSet = {};
    const accounts = new Map<string, SfAccount>();
    const txs = new Map<string, SfTx[]>();
    const warnings: string[] = [];
    let reauth = false;
    for (const w of windows(start, now)) {
      const set = await getAccounts(access, {
        "start-date": String(w.from), ...(w.to ? { "end-date": String(w.to) } : {}), pending: "1",
      });
      const m = serverMessages(set);
      for (const x of m.warnings) if (!warnings.includes(x)) warnings.push(x);
      reauth ||= m.reauth;
      latest = set;
      for (const a of set.accounts ?? []) {
        const id = String(a.id);
        accounts.set(id, a);
        txs.set(id, [...(txs.get(id) ?? []), ...(a.transactions ?? [])]);
      }
    }
    // Server messages can carry connection names that help ("Wells Fargo - Jane needs attention").
    const conns = new Map((latest.connections ?? []).map((c) => [c.conn_id, c.name]));
    const label = (a: SfAccount) => conns.get(a.conn_id ?? "") ?? a.org?.name;

    const accountIns = [...accounts.values()].map((a) => {
      const ai = accountIn(a);
      const l = label(a);
      return l && !a.name.toLowerCase().includes(l.toLowerCase()) && accounts.size > 1 ? { ...ai, officialName: l } : ai;
    });

    const byId = new Map<string, TxIn>();
    for (const [id, list] of txs) {
      const a = accounts.get(id)!;
      const currency = cur(a.currency);
      for (const t of list) {
        const row = txIn(id, currency, t, ctx.today);
        if (row) byId.set(row.externalId, row);
      }
    }
    const upsert = [...byId.values()];

    // Pending transactions often come back under a new id once they post. Drop prior pending rows that no
    // longer appear, but only when this sync saw no errors (a failed account looks the same as "gone") and
    // only if the row sits inside the fetched window.
    const seen = new Set(upsert.map((t) => t.externalId));
    const startDate = unixToDate(start);
    const removeExternalIds = warnings.length || reauth
      ? []
      : (cursor?.pending ?? []).filter((p) => !seen.has(p.id) && p.date >= startDate).map((p) => p.id);
    const stillPending = upsert.filter((t) => t.pending).map((t) => ({ id: t.externalId, date: t.date }));
    const carried = warnings.length || reauth ? (cursor?.pending ?? []).filter((p) => !seen.has(p.id)) : [];

    const inv = mapHoldings([...accounts.values()]);
    const batch: SyncBatch = {
      accounts: accountIns,
      transactions: { upsert, removeExternalIds },
      ...(inv ?? {}),
      cursor: { lastStart: now, pending: [...stillPending, ...carried] } satisfies Cursor,
      status: reauth ? "needs_reauth" : "ok",
      warnings,
    };
    return batch;
  },

  // Nothing to revoke from here: SimpleFIN has no revoke endpoint for an Access URL. The user should also
  // disable the token under "Applications" on the SimpleFIN Bridge so the URL stops working.
  async disconnect() {},
};
