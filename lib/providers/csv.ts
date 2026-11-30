// CSV import provider ("upload" kind).
//
// Flow (providers never touch the database; lib/csv/import.ts is the core-side orchestrator):
//   1. The server parses and validates the upload (lib/csv/*), then calls complete() once per NEW imported
//      account. That creates one fin.connections row per CSV account (externalId = random id).
//   2. The orchestrator stores the parsed, already-deduplicated rows on the connection's `cursor` as a
//      `pending` import (plus the account definition), then runs the normal syncConnection().
//   3. sync() (below) turns `pending` into a SyncBatch and returns a cursor with `pending: null`. Core's
//      applyBatch writes the rows and the cursor in ONE transaction, so a failed apply leaves `pending` in
//      place (safe to retry) and a successful one clears it. Later cron syncs see no pending import and
//      re-emit the same account (so balances aren't wiped) with no transactions.
// Re-imports: ids are deterministic (lib/csv/ids.ts) and core upserts on (connection_id, external_id).
import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { Provider, SyncBatch, TxIn } from "./types";
import { ProviderError } from "./types";

/** Every CSV connection holds exactly one account with this external id. */
export const CSV_ACCOUNT_ID = "main";

export const ACCOUNT_TYPES = {
  checking: { type: "depository", subtype: "checking", label: "Checking" },
  savings: { type: "depository", subtype: "savings", label: "Savings" },
  credit: { type: "credit", subtype: "credit card", label: "Credit card" },
  loan: { type: "loan", subtype: null, label: "Loan" },
  investment: { type: "investment", subtype: null, label: "Investment" },
  other: { type: "other", subtype: null, label: "Other" },
} as const;
export type AccountKind = keyof typeof ACCOUNT_TYPES;

export const csvAccountSchema = z.object({
  name: z.string().trim().min(1, "Give the account a name.").max(80),
  kind: z.enum(["checking", "savings", "credit", "loan", "investment", "other"]),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, "Use a 3-letter currency code, like USD."),
});
export type CsvAccountInput = z.infer<typeof csvAccountSchema>;

/** Compact row form kept on the connection cursor between "parsed" and "applied". */
export type PendingTx = { i: string; d: string; a: number; n: string; c: string | null; t: boolean; x: string | null };
export type Pending = { id: string; tx: PendingTx[]; balances: { date: string; current: number }[]; file?: string };

export type CsvCursor = {
  account: CsvAccountInput & { current: number | null; balanceAsOf: string | null };
  pending: Pending | null;
  imports: number;
  lastImport?: { at: string; file?: string; rows: number };
};

export const csvProvider: Provider<Record<string, never>> = {
  id: "csv",
  name: "CSV import",
  description: "Import history and accounts no aggregator covers, from a bank or app export (Mint, YNAB, Quicken, ...).",
  capabilities: { transactions: true, holdings: false, webhooks: false },
  connect: { kind: "upload", accept: [".csv"] },

  /** payload: { name, kind, currency }. One connection per imported account. */
  async complete(_ctx, payload) {
    const a = csvAccountSchema.safeParse(payload);
    if (!a.success) throw new ProviderError(a.error.issues[0]?.message ?? "Invalid account.", "BAD_INPUT");
    return { externalId: `csv-${randomBytes(8).toString("hex")}`, institution: a.data.name };
  },

  async sync(ctx, conn) {
    const cur = conn.cursor as CsvCursor | null;
    if (!cur?.account) {
      return { accounts: [], cursor: cur ?? null, warnings: ["This CSV account has no data yet. Import a file from Settings."] };
    }
    const { pending } = cur;
    let { current, balanceAsOf } = cur.account;
    if (pending?.balances.length) {
      const latest = pending.balances[pending.balances.length - 1]; // sorted ascending by the importer
      if (!balanceAsOf || latest.date >= balanceAsOf) { current = latest.current; balanceAsOf = latest.date; }
    }
    const def = cur.account;
    const kind = ACCOUNT_TYPES[def.kind] ?? ACCOUNT_TYPES.other;
    const batch: SyncBatch = {
      accounts: [{ externalId: CSV_ACCOUNT_ID, name: def.name, type: kind.type, subtype: kind.subtype, currency: def.currency, current, available: null }],
      cursor: {
        ...cur,
        account: { ...def, current, balanceAsOf },
        pending: null,
        imports: cur.imports + (pending ? 1 : 0),
        lastImport: pending ? { at: ctx.today, file: pending.file, rows: pending.tx.length } : cur.lastImport,
      } satisfies CsvCursor,
      status: "ok",
    };
    if (pending) {
      batch.transactions = {
        upsert: pending.tx.map((t): TxIn => ({
          externalId: t.i, accountExternalId: CSV_ACCOUNT_ID, date: t.d, amount: t.a, currency: def.currency,
          description: t.n, category: t.c, isTransfer: t.t, raw: { source: "csv", category: t.x },
        })),
      };
      batch.balanceHistory = pending.balances.map((b) => ({ accountExternalId: CSV_ACCOUNT_ID, date: b.date, current: b.current }));
    }
    return batch;
  },
};
