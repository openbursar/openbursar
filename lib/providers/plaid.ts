import { envVar } from "../env";
import { decodeProtectedHeader, importJWK, jwtVerify, type JWK } from "jose";
import {
  Configuration, CountryCode, PlaidApi, PlaidEnvironments, Products,
  type LinkTokenCreateRequest, type Transaction, type TransactionStream, type AccountBase as PlaidAccount,
} from "plaid/legacy";
import { z } from "zod";
import { safeEqual, sha256hex } from "../crypto";
import { looksLikeTransfer } from "../transfers";
import { ProviderError, type AccountIn, type Ctx, type Provider, type RecurringIn, type SyncBatch, type TxIn } from "./types";

const configSchema = z.object({
  clientId: z.string().min(10, "Paste your Plaid client_id"),
  secret: z.string().min(10, "Paste your Plaid secret"),
  env: z.enum(["sandbox", "production"]),
});
export type PlaidConfig = z.infer<typeof configSchema>;
type Cursor = { tx?: string | null; invSeeded?: boolean } | null;

const clients = new Map<string, PlaidApi>();
function client(c: PlaidConfig): PlaidApi {
  const k = `${c.env}:${c.clientId}:${sha256hex(c.secret).slice(0, 12)}`;
  let api = clients.get(k);
  if (!api) {
    api = new PlaidApi(new Configuration({
      basePath: envVar("PLAID_BASE_URL") ?? PlaidEnvironments[c.env], // PLAID_BASE_URL: test/proxy override
      baseOptions: { headers: { "PLAID-CLIENT-ID": c.clientId, "PLAID-SECRET": c.secret } },
    }));
    clients.set(k, api);
  }
  return api;
}

const countryCodes = () => (envVar("PLAID_COUNTRY_CODES") ?? "US").split(",").map((x) => x.trim().toUpperCase() as CountryCode);
const errData = (e: unknown) => (e as { response?: { data?: { error_code?: string; error_message?: string; display_message?: string } } })?.response?.data;
export const errCode = (e: unknown) => errData(e)?.error_code;

const BENIGN = new Set(["PRODUCTS_NOT_SUPPORTED", "PRODUCT_NOT_ENABLED", "NO_INVESTMENT_ACCOUNTS", "NO_INVESTMENT_AUTH_ACCOUNTS",
  "INVALID_PRODUCT", "PRODUCT_NOT_READY", "ADDITIONAL_CONSENT_REQUIRED", "NO_ACCOUNTS"]);
const REAUTH = new Set(["ITEM_LOGIN_REQUIRED", "PENDING_EXPIRATION", "ACCESS_NOT_GRANTED", "ITEM_LOCKED", "USER_PERMISSION_REVOKED"]);

/** Plain-language messages for errors users can act on. */
const HINTS: Record<string, string> = {
  INVALID_API_KEYS: "Those keys don't match. Make sure the secret is for the selected environment (Sandbox vs Production).",
  INVALID_SECRET: "That secret isn't valid for the selected environment.",
  INVALID_CLIENT_ID: "That client_id isn't recognized. Copy it from Plaid's dashboard under Developers → Keys.",
  ITEM_LOGIN_REQUIRED: "Your bank needs you to sign in again. Use Reconnect.",
  PENDING_EXPIRATION: "Access to this bank expires soon. Use Reconnect to keep syncing.",
  INSTITUTION_DOWN: "The bank is having problems right now; OpenBursar will retry automatically.",
  INSTITUTION_NOT_RESPONDING: "The bank isn't responding right now; OpenBursar will retry automatically.",
  PRODUCT_NOT_ENABLED: "Your Plaid account doesn't have this product enabled. Enable Transactions and Investments in Plaid's dashboard.",
};

export function toProviderError(e: unknown): ProviderError {
  const d = errData(e);
  if (!d?.error_code) return new ProviderError(String((e as Error)?.message ?? e));
  return new ProviderError(`${d.error_code}: ${d.display_message ?? d.error_message ?? ""}`.trim(), d.error_code, REAUTH.has(d.error_code), HINTS[d.error_code]);
}

export type IsTransferOpts = {
  merchant?: string | null;
  description?: string | null;
};

/** Transfers between own accounts and credit-card payments aren't spending. */
export function isTransfer(primary?: string | null, detailed?: string | null, opts?: IsTransferOpts): boolean {
  if (!opts) {
    return primary === "TRANSFER_IN" || primary === "TRANSFER_OUT" || detailed === "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT";
  }
  return looksLikeTransfer({
    category: primary,
    categoryDetailed: detailed,
    merchant: opts.merchant,
    description: opts.description,
  });
}

export const accountIn = (a: Pick<PlaidAccount, "account_id" | "name" | "official_name" | "mask" | "type" | "subtype" | "balances">): AccountIn => ({
  externalId: a.account_id, name: a.name, officialName: a.official_name ?? null, mask: a.mask ?? null,
  type: a.type, subtype: a.subtype ?? null,
  currency: a.balances.iso_currency_code ?? a.balances.unofficial_currency_code ?? null,
  current: a.balances.current ?? null, available: a.balances.available ?? null, limit: a.balances.limit ?? null,
});

export const txIn = (t: Transaction): TxIn => {
  const primary = t.personal_finance_category?.primary ?? null;
  const detailed = t.personal_finance_category?.detailed ?? null;
  return {
    externalId: t.transaction_id, accountExternalId: t.account_id, date: t.date, authorizedDate: t.authorized_date ?? null,
    amount: -t.amount, currency: t.iso_currency_code ?? t.unofficial_currency_code ?? null,
    description: t.name, merchant: t.merchant_name ?? null, logoUrl: t.logo_url ?? null, website: t.website ?? null,
    category: primary, categoryDetailed: detailed,
    isTransfer: isTransfer(primary, detailed, { merchant: t.merchant_name, description: t.name }),
    pending: t.pending, paymentChannel: t.payment_channel ?? null,
  };
};

/** Recurring streams: amounts are signed by direction (negative = outflow) whatever sign Plaid sends. */
export const recurringIn = (s: TransactionStream, direction: "outflow" | "inflow"): RecurringIn => {
  const sign = direction === "outflow" ? -1 : 1;
  const amt = (v?: number | null) => (v == null ? null : sign * Math.abs(v));
  return {
    externalId: s.stream_id, accountExternalId: s.account_id, direction, description: s.description,
    merchant: s.merchant_name ?? null, category: s.personal_finance_category?.primary ?? null, frequency: s.frequency,
    averageAmount: amt(s.average_amount?.amount), lastAmount: amt(s.last_amount?.amount),
    firstDate: s.first_date ?? null, lastDate: s.last_date ?? null, predictedNextDate: s.predicted_next_date ?? null,
    isActive: s.is_active, status: s.status,
  };
};

export const daysBefore = (iso: string, n: number) => new Date(new Date(iso + "T00:00:00Z").getTime() - n * 86400_000).toISOString().slice(0, 10);
const keyCache = new Map<string, CryptoKey | Uint8Array>();

export const plaidProvider: Provider<PlaidConfig> = {
  id: "plaid",
  name: "Plaid",
  description: "Banks, credit cards and brokerages in the US and Canada (12,000+ institutions).",
  capabilities: { transactions: true, holdings: true, webhooks: true, historyDays: 730 },
  connect: { kind: "widget" },
  configSchema,

  configFromEnv() {
    const id = envVar("PLAID_CLIENT_ID"), secret = envVar("PLAID_SECRET");
    if (!id || !secret) return undefined;
    return { clientId: id, secret, env: envVar("PLAID_ENV") === "production" ? "production" : "sandbox" };
  },

  async validateConfig(config) {
    try {
      await client(config).institutionsGet({ count: 1, offset: 0, country_codes: countryCodes() });
    } catch (e) {
      throw toProviderError(e);
    }
  },

  async begin(ctx, input) {
    // OAuth banks (Chase, Bank of America, ...) send the user back to this page in Production. Plaid rejects the
    // link token if the URI isn't registered under Developers → API → Allowed redirect URIs, so fall back to no
    // redirect (non-OAuth banks keep working) and surface the registration step in Setup.
    const redirectUri = envVar("PLAID_REDIRECT_URI") ?? (ctx.baseUrl.startsWith("https://") ? `${ctx.baseUrl}/plaid/oauth-return` : undefined);
    const base: LinkTokenCreateRequest = {
      user: { client_user_id: "owner" },
      client_name: "OpenBursar",
      country_codes: countryCodes(),
      language: envVar("PLAID_LANGUAGE") ?? "en",
      webhook: `${ctx.baseUrl}/api/webhooks/plaid`,
    };
    const brokerage = input.options?.kind === "brokerage";
    const request: LinkTokenCreateRequest = input.connection?.secret
      // Update mode: repair the login of an existing connection (reuses the same Item; no new Trial slot).
      ? { ...base, access_token: input.connection.secret }
      : {
          ...base,
          products: [brokerage ? Products.Investments : Products.Transactions],
          optional_products: [brokerage ? Products.Transactions : Products.Investments],
          transactions: { days_requested: 730 },
        };
    const create = (r: LinkTokenCreateRequest) => client(ctx.config).linkTokenCreate(r);
    try {
      if (redirectUri) {
        try {
          const { data } = await create({ ...request, redirect_uri: redirectUri });
          return { token: data.link_token, redirectUri };
        } catch (e) {
          const d = errData(e);
          const redirectProblem = d?.error_code === "INVALID_FIELD" && /redirect/i.test(`${d.error_message ?? ""}`);
          if (!redirectProblem) throw e;
        }
      }
      const { data } = await create(request);
      return { token: data.link_token };
    } catch (e) {
      throw toProviderError(e);
    }
  },

  async complete(ctx, payload) {
    const publicToken = typeof payload.public_token === "string" ? payload.public_token : "";
    if (!publicToken) throw new ProviderError("public_token is required");
    const api = client(ctx.config);
    try {
      const { data } = await api.itemPublicTokenExchange({ public_token: publicToken });
      const meta = payload.institution as { name?: string; institution_id?: string } | undefined;
      let institution = meta?.name ?? null;
      if (!institution) {
        const item = (await api.itemGet({ access_token: data.access_token })).data.item;
        if (item.institution_id) {
          institution = (await api.institutionsGetById({ institution_id: item.institution_id, country_codes: countryCodes() })).data.institution.name;
        }
      }
      return { externalId: data.item_id, institution, secret: data.access_token };
    } catch (e) {
      throw toProviderError(e);
    }
  },

  async sync(ctx, conn) {
    const api = client(ctx.config);
    const token = conn.secret!;
    const cursor = (conn.cursor ?? {}) as NonNullable<Cursor>;
    const batch: SyncBatch = { accounts: [], cursor: { ...cursor }, warnings: [] };
    let reauth = false;

    const attempt = async <T>(label: string, fn: () => Promise<T>): Promise<T | undefined> => {
      try {
        return await fn();
      } catch (e) {
        const code = errCode(e);
        if (code && BENIGN.has(code)) return undefined;
        if (code && REAUTH.has(code)) reauth = true;
        const pe = toProviderError(e);
        batch.warnings!.push(`${label}: ${pe.message}`);
        return undefined;
      }
    };

    // Transactions (cursor-based). Restart pagination if Plaid reports a mutation mid-way.
    await attempt("transactions", async () => {
      for (let tries = 0; tries < 3; tries++) {
        let c = cursor.tx ?? undefined;
        const upsert: TxIn[] = [], removed: string[] = [];
        try {
          let more = true;
          while (more) {
            const { data } = await api.transactionsSync({ access_token: token, cursor: c, count: 500 });
            upsert.push(...data.added.map(txIn), ...data.modified.map(txIn));
            removed.push(...data.removed.map((r) => r.transaction_id));
            more = data.has_more;
            c = data.next_cursor;
          }
        } catch (e) {
          if (errCode(e) === "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION") continue;
          throw e;
        }
        batch.transactions = { upsert, removeExternalIds: removed };
        (batch.cursor as NonNullable<Cursor>).tx = c ?? null;
        return;
      }
      throw new Error("transactions changed during pagination; will retry next sync");
    });

    // Balances (cached /accounts/get; never the per-call-billed /accounts/balance/get).
    const accounts = await attempt("balances", async () => (await api.accountsGet({ access_token: token })).data.accounts);
    if (accounts) batch.accounts = accounts.map(accountIn);

    if (accounts?.some((a) => a.type === "investment")) {
      await attempt("holdings", async () => {
        const { data } = await api.investmentsHoldingsGet({ access_token: token });
        batch.securities = data.securities.map((s) => ({
          externalId: s.security_id, ticker: s.ticker_symbol ?? null, name: s.name ?? null, type: s.type ?? null,
          isin: s.isin ?? null, cusip: s.cusip ?? null, closePrice: s.close_price ?? null,
          closePriceAsOf: s.close_price_as_of ?? null, currency: s.iso_currency_code ?? s.unofficial_currency_code ?? null,
        }));
        batch.holdings = data.holdings.map((h) => ({
          accountExternalId: h.account_id, securityExternalId: h.security_id, quantity: h.quantity,
          price: h.institution_price, value: h.institution_value, costBasis: h.cost_basis ?? null,
          currency: h.iso_currency_code ?? h.unofficial_currency_code ?? null,
        }));
      });
      await attempt("investment_transactions", async () => {
        const start = daysBefore(ctx.today, cursor.invSeeded ? 30 : 730);
        const out: NonNullable<SyncBatch["investmentTransactions"]> = [];
        let offset = 0, total = Infinity;
        while (offset < total) {
          const { data } = await api.investmentsTransactionsGet({
            access_token: token, start_date: start, end_date: ctx.today, options: { count: 500, offset },
          });
          total = data.total_investment_transactions;
          for (const s of data.securities) {
            batch.securities ??= [];
            if (!batch.securities.some((x) => x.externalId === s.security_id)) {
              batch.securities.push({ externalId: s.security_id, ticker: s.ticker_symbol ?? null, name: s.name ?? null, type: s.type ?? null });
            }
          }
          out.push(...data.investment_transactions.map((t) => ({
            externalId: t.investment_transaction_id, accountExternalId: t.account_id, securityExternalId: t.security_id ?? null,
            date: t.date, description: t.name, type: t.type, subtype: t.subtype, quantity: t.quantity, price: t.price,
            amount: t.amount == null ? null : -t.amount, fees: t.fees ?? null, currency: t.iso_currency_code ?? t.unofficial_currency_code ?? null,
          })));
          offset += data.investment_transactions.length;
          if (!data.investment_transactions.length) break;
        }
        batch.investmentTransactions = out;
        (batch.cursor as NonNullable<Cursor>).invSeeded = true;
      });
    }

    // Recurring streams: on connect, daily cron and webhooks (not on agent-triggered refreshes).
    if (ctx.reason !== "refresh") {
      await attempt("recurring", async () => {
        const { data } = await api.transactionsRecurringGet({ access_token: token });
        batch.recurring = [...data.outflow_streams.map((s) => recurringIn(s, "outflow")), ...data.inflow_streams.map((s) => recurringIn(s, "inflow"))];
      });
    }

    batch.status = reauth ? "needs_reauth" : "ok";
    return batch;
  },

  async webhook(ctx, req, body) {
    // Verify Plaid's ES256 JWT over the SHA-256 of the body.
    const token = req.headers.get("plaid-verification");
    if (!token) return null;
    const { alg, kid } = decodeProtectedHeader(token);
    if (alg !== "ES256" || !kid || !/^[\w-]{8,128}$/.test(kid)) return null;
    let key = keyCache.get(kid);
    if (!key) {
      if (keyCache.size > 20) keyCache.clear();
      const { data } = await client(ctx.config).webhookVerificationKeyGet({ key_id: kid });
      key = await importJWK(data.key as unknown as JWK, "ES256");
      keyCache.set(kid, key);
    }
    const { payload } = await jwtVerify(token, key, { maxTokenAge: "5 min" });
    if (typeof payload.request_body_sha256 !== "string" || !safeEqual(payload.request_body_sha256, sha256hex(body))) return null;

    const evt = JSON.parse(body) as { webhook_type: string; webhook_code: string; item_id: string; error?: { error_message?: string } };
    switch (`${evt.webhook_type}:${evt.webhook_code}`) {
      case "TRANSACTIONS:SYNC_UPDATES_AVAILABLE":
      case "TRANSACTIONS:RECURRING_TRANSACTIONS_UPDATE":
      case "HOLDINGS:DEFAULT_UPDATE":
      case "INVESTMENTS_TRANSACTIONS:DEFAULT_UPDATE":
      case "ITEM:LOGIN_REPAIRED":
        return { externalId: evt.item_id, action: "sync" };
      case "ITEM:ERROR":
      case "ITEM:PENDING_EXPIRATION":
      case "ITEM:PENDING_DISCONNECT":
        return { externalId: evt.item_id, action: "needs_reauth", message: evt.error?.error_message ?? evt.webhook_code };
      default:
        return null;
    }
  },

  async disconnect(ctx, conn) {
    if (!conn.secret) return;
    try {
      await client(ctx.config).itemRemove({ access_token: conn.secret });
    } catch (e) {
      const code = errCode(e);
      if (code !== "ITEM_NOT_FOUND" && code !== "INVALID_ACCESS_TOKEN") throw toProviderError(e);
    }
  },
};

/** Sandbox only: create a test connection without Plaid Link (used by the setup wizard). */
export async function createSandboxItem(ctx: Ctx<PlaidConfig>): Promise<{ publicToken: string }> {
  if (ctx.config.env !== "sandbox") throw new ProviderError("Test banks are only available in Sandbox.");
  try {
    const { data } = await client(ctx.config).sandboxPublicTokenCreate({
      institution_id: "ins_109508", // First Platypus Bank
      initial_products: [Products.Transactions, Products.Investments],
      options: { webhook: `${ctx.baseUrl}/api/webhooks/plaid` },
    });
    return { publicToken: data.public_token };
  } catch (e) {
    throw toProviderError(e);
  }
}
