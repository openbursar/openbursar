// The provider contract. A provider FETCHES and NORMALIZES; it never touches the database.
// Core (lib/sync.ts) owns leases, id mapping, upserts, snapshots and the sync log.
import type { z } from "zod";
import type { ConfigField } from "../plugin";

export type SyncReason = "connect" | "webhook" | "cron" | "refresh";

export type Ctx<Config> = {
  config: Config;
  today: string;               // household-local YYYY-MM-DD
  baseUrl: string;             // public URL (webhooks, redirects)
  reason?: SyncReason;
};

export type AccountIn = {
  externalId: string;
  name: string; officialName?: string | null; mask?: string | null;
  type: "depository" | "credit" | "loan" | "investment" | "other" | string;
  subtype?: string | null;
  currency?: string | null;
  current?: number | null; available?: number | null; limit?: number | null;
  raw?: unknown;
};

export type TxIn = {
  externalId: string; accountExternalId: string;
  date: string; authorizedDate?: string | null;
  amount: number;              // NEGATIVE = money out (providers flip signs as needed)
  currency?: string | null;
  description: string; merchant?: string | null; logoUrl?: string | null; website?: string | null;
  category?: string | null;    // canonical (Plaid primary taxonomy, e.g. FOOD_AND_DRINK)
  categoryDetailed?: string | null;
  isTransfer?: boolean; pending?: boolean; paymentChannel?: string | null;
  raw?: unknown;
};

export type SecurityIn = {
  externalId: string; ticker?: string | null; name?: string | null; type?: string | null;
  isin?: string | null; cusip?: string | null; closePrice?: number | null; closePriceAsOf?: string | null; currency?: string | null;
};

export type HoldingIn = {
  accountExternalId: string; securityExternalId: string;
  quantity: number | null; price?: number | null; value?: number | null; costBasis?: number | null; currency?: string | null;
};

export type InvTxIn = {
  externalId: string; accountExternalId: string; securityExternalId?: string | null;
  date: string; description?: string | null; type?: string | null; subtype?: string | null;
  quantity?: number | null; price?: number | null;
  amount?: number | null;      // NEGATIVE = cash out of the account
  fees?: number | null; currency?: string | null;
};

export type RecurringIn = {
  externalId: string; accountExternalId?: string | null; direction: "outflow" | "inflow";
  description?: string | null; merchant?: string | null; category?: string | null; frequency?: string | null;
  averageAmount?: number | null; lastAmount?: number | null;   // signed: negative = outflow
  firstDate?: string | null; lastDate?: string | null; predictedNextDate?: string | null;
  isActive?: boolean; status?: string | null;
};

export type SyncBatch = {
  accounts: AccountIn[];                                   // full current list with balances
  transactions?: { upsert: TxIn[]; removeExternalIds?: string[] };
  securities?: SecurityIn[];
  holdings?: HoldingIn[];                                  // full current positions (core snapshots them for today)
  investmentTransactions?: InvTxIn[];
  recurring?: RecurringIn[];                               // full replacement when present
  /** Optional history backfill (demo, CSV import, providers with balance history). */
  balanceHistory?: { accountExternalId: string; date: string; current: number | null; available?: number | null }[];
  holdingHistory?: (HoldingIn & { date: string })[];
  cursor: unknown;
  status?: "ok" | "needs_reauth";
  warnings?: string[];
};

export type Connected = { externalId: string; institution?: string | null; secret?: string | null; expiresAt?: Date | null };
export type ConnRef = { externalId: string; secret?: string | null; cursor: unknown };

export type ConnectKind =
  | { kind: "widget" }     // provider JS widget (Plaid Link); begin() returns a token
  | { kind: "token" }      // the user fills in `fields` (a setup token, an API key, addresses); posted to complete()
  | { kind: "redirect" }   // begin() returns { redirectUri }; the browser goes there and returns to the callback
  | { kind: "upload"; accept: string[] }
  | { kind: "none" };      // demo, manual

export interface Provider<Config = unknown> {
  id: string;
  name: string;
  description: string;
  capabilities: { transactions: boolean; holdings: boolean; webhooks: boolean; historyDays?: number };
  connect: ConnectKind;
  /**
   * The connect form for kinds `token` and `redirect`, rendered by core (no island needed). Same shape as plugin
   * `fields`. `token`: the values are posted as the payload of complete(), keyed by field key. `redirect`: they are
   * posted as `options` of begin(). Providers without `fields` keep their own UI (Plaid, SnapTrade).
   */
  fields?: ConfigField[];
  /** Zod schema for keys the user enters in the setup wizard (stored encrypted). Omit if none needed. */
  configSchema?: z.ZodType<Config>;
  /** Load config from env (overrides stored config). */
  configFromEnv?(): Config | undefined;
  /** Check that config works (e.g. API keys valid). Throw a ProviderError with a helpful message. */
  validateConfig?(config: Config): Promise<void>;

  /** `redirect` kind: return { token, redirectUri }. The user comes back to connectCallbackUrl(ctx.baseUrl, id) with the
   *  query parameters the provider appends; core passes them as the payload of complete(). */
  begin?(ctx: Ctx<Config>, input: { connection?: ConnRef; options?: Record<string, unknown> }): Promise<{ token: string; redirectUri?: string }>;
  complete(ctx: Ctx<Config>, payload: Record<string, unknown>): Promise<Connected>;
  sync(ctx: Ctx<Config>, conn: ConnRef): Promise<SyncBatch>;
  /** Verify and interpret an incoming webhook. Return null to ignore. */
  webhook?(ctx: Ctx<Config>, req: Request, body: string): Promise<{ externalId: string; action: "sync" | "needs_reauth" | "ok"; message?: string } | null>;
  disconnect?(ctx: Ctx<Config>, conn: ConnRef): Promise<void>;
}

export class ProviderError extends Error {
  constructor(message: string, public code?: string, public needsReauth = false, public hint?: string) {
    super(message);
  }
}
