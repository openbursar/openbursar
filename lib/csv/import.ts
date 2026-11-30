// Core-side orchestration of a CSV import (this is NOT a provider: it may touch the database).
// Everything the browser says is re-validated here against the uploaded bytes.
import { z } from "zod";
import { all, exec, first, inList, json, sql } from "../db";
import { createConnection, syncConnection } from "../sync";
import { csvProvider, csvAccountSchema, type CsvAccountInput, type CsvCursor, type Pending } from "../providers/csv";
import { providerCtx, ProviderError } from "../providers";
import { UUID_RE } from "../http";
import { CsvError, MAX_ROWS, parseCsv } from "./parse";
import { detectMapping, looksLikeData, normalizeRows, closingBalances, validateMapping, type ColumnInfo, type Mapping } from "./map";
import { withExternalIds } from "./ids";

export const mappingSchema = z.object({
  hasHeader: z.boolean(),
  date: z.number().int().min(0).max(500),
  description: z.number().int().min(0).max(500),
  amount: z.number().int().min(0).max(500).nullish(),
  debit: z.number().int().min(0).max(500).nullish(),
  credit: z.number().int().min(0).max(500).nullish(),
  typeColumn: z.number().int().min(0).max(500).nullish(),
  category: z.number().int().min(0).max(500).nullish(),
  balance: z.number().int().min(0).max(500).nullish(),
  dateFormat: z.enum(["ymd", "mdy", "dmy", "named"]),
  positiveIsOut: z.boolean(),
  negateBalance: z.boolean(),
});

export const targetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("new"), account: csvAccountSchema }),
  z.object({ kind: z.literal("existing"), connectionId: z.string().regex(UUID_RE) }),
]);
export type ImportTarget = z.infer<typeof targetSchema>;

// ---------- preview ----------

export type Preview = {
  rowCount: number;
  delimiter: string;
  hasHeader: boolean;
  headers: string[];
  /** First 10 data rows, raw strings. */
  rows: string[][];
  columns: ColumnInfo[];
  mapping: Mapping;
  issues: string[];
};

function table(text: string, hasHeaderOverride?: boolean) {
  const { rows, delimiter } = parseCsv(text);
  if (rows.length === 0) throw new CsvError("The file has no rows.");
  const width = Math.max(...rows.slice(0, 200).map((r) => r.length));
  if (width > 200) throw new CsvError("That file has too many columns to be a transaction export.");
  const padded = rows.map((r) => (r.length >= width ? r : [...r, ...Array(width - r.length).fill("")]));
  const hasHeader = hasHeaderOverride ?? !looksLikeData(padded[0]);
  const header = hasHeader ? padded[0].map((h, i) => h.trim() || `Column ${i + 1}`) : padded[0].map((_, i) => `Column ${i + 1}`);
  const body = hasHeader ? padded.slice(1) : padded;
  if (body.length === 0) throw new CsvError("The file has a header but no transactions.");
  if (body.length > MAX_ROWS) throw new CsvError(`Too many rows (the limit is ${MAX_ROWS.toLocaleString("en-US")}).`);
  return { header, body, delimiter, hasHeader };
}

export function previewCsv(text: string, hasHeaderOverride?: boolean): Preview {
  const { header, body, delimiter, hasHeader } = table(text, hasHeaderOverride);
  const { mapping, columns, issues } = detectMapping(header, body, hasHeader);
  return { rowCount: body.length, delimiter, hasHeader, headers: header, rows: body.slice(0, 10), columns, mapping, issues };
}

// ---------- import ----------

export type ImportSummary = {
  total: number;          // data rows in the file
  imported: number;       // new transactions
  duplicates: number;     // already in this account, skipped
  skipped: number;        // unreadable rows
  skippedExamples: string[];
  firstDate: string | null;
  lastDate: string | null;
  balanceDays: number;    // days of balance history backfilled
  account: string;
  connectionId?: string;
  dryRun: boolean;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function runImport(input: { text: string; fileName?: string; mapping: unknown; target: unknown; dryRun?: boolean }): Promise<ImportSummary> {
  const mapping = mappingSchema.parse(input.mapping) as Mapping;
  const target = targetSchema.parse(input.target);
  const { body } = table(input.text, mapping.hasHeader);
  const width = body[0]?.length ?? 0;
  const bad = validateMapping(mapping, width);
  if (bad) throw new CsvError(bad);

  const norm = normalizeRows(body, mapping);
  if (norm.rows.length === 0) {
    const why = norm.skipped[0] ? ` For example, line ${norm.skipped[0].line}: ${norm.skipped[0].reason}.` : "";
    throw new CsvError(`None of the ${norm.total} rows could be read with these settings.${why} Check the date format and column choices.`);
  }
  if (norm.skipped.length > norm.total * 0.5) {
    throw new CsvError(`More than half of the rows could not be read (${norm.skipped.length} of ${norm.total}). Check the date format and column choices.`);
  }
  const rows = withExternalIds(norm.rows);
  // Which of these ids does the target account already have?
  let connectionId: string | undefined;
  let existing = new Set<string>();
  let account: CsvAccountInput;
  let prior: CsvCursor | null = null;
  if (target.kind === "existing") {
    const c = await first<{ id: string; cursor: string | null }>(sql`
      select id, cursor from fin_connections where id = ${target.connectionId} and provider = 'csv' and status <> 'disconnected'`);
    const cur0 = c?.cursor ? (JSON.parse(c.cursor) as CsvCursor) : null;
    if (!c || !cur0?.account) throw new CsvError("That CSV account no longer exists. Choose a different target.");
    connectionId = c.id; prior = cur0; account = cur0.account;
    const ids = rows.map((r) => r.externalId);
    for (let i = 0; i < ids.length; i += 5000) {
      const got = await all<{ external_id: string }>(sql`
        select external_id from fin_transactions where connection_id = ${connectionId} and external_id in ${inList(ids.slice(i, i + 5000))}`);
      for (const g of got) existing.add(g.external_id);
    }
  } else {
    account = target.account;
    existing = new Set();
  }

  const fresh = rows.filter((r) => !existing.has(r.externalId));
  const balances = closingBalances(rows);
  const summary: ImportSummary = {
    total: norm.total, imported: fresh.length, duplicates: rows.length - fresh.length, skipped: norm.skipped.length,
    skippedExamples: norm.skipped.slice(0, 3).map((s) => `line ${s.line}: ${s.reason}`),
    firstDate: norm.firstDate, lastDate: norm.lastDate, balanceDays: balances.length, account: account.name, connectionId, dryRun: !!input.dryRun,
  };
  if (input.dryRun) return summary;

  const pending: Pending = {
    id: crypto.randomUUID(), file: input.fileName?.slice(0, 120), balances,
    tx: fresh.map((r) => ({ i: r.externalId, d: r.date, a: r.amount, n: r.description, c: r.category, t: r.isTransfer, x: r.categoryText })),
  };

  let created = false;
  if (!connectionId) {
    const ctx = await providerCtx(csvProvider);
    connectionId = await createConnection("csv", await csvProvider.complete(ctx, account));
    created = true;
    summary.connectionId = connectionId;
  }
  try {
    const base: CsvCursor = prior ?? { account: { ...account, current: null, balanceAsOf: null }, pending: null, imports: 0 };
    // A concurrent sync (cron) may hold the lease and later overwrite the cursor; write + sync until our pending
    // import has been applied (sync clears it in the same transaction as the rows).
    let applied = false;
    for (let attempt = 0; attempt < 5 && !applied; attempt++) {
      const cur = await readCursor(connectionId);
      const start = cur?.account ? cur : base;
      const next: CsvCursor = { ...start, pending };
      await exec(sql`update fin_connections set cursor = ${json(next)} where id = ${connectionId}`);
      const res = await syncConnection(connectionId, "connect");
      if (res.errors.length && !res.skipped) throw new ProviderError(res.errors[0]);
      const after = { cursor: await readCursor(connectionId) };
      // Applied = our pending import was consumed (imports counter advanced), not merely absent.
      applied = !!after?.cursor && after.cursor.pending?.id !== pending.id && after.cursor.imports > start.imports;
      if (!applied) await sleep(1000 * (attempt + 1));
    }
    if (!applied) throw new ProviderError("Another sync was running; try the import again in a minute.");
  } catch (e) {
    if (created && connectionId) await exec(sql`delete from fin_connections where id = ${connectionId}`);
    else if (connectionId) await exec(sql`update fin_connections set cursor = json_set(cursor, '$.pending', json('null')) where id = ${connectionId} and json_extract(cursor, '$.pending.id') = ${pending.id}`);
    throw e;
  }
  return summary;
}

async function readCursor(connectionId: string): Promise<CsvCursor | null> {
  const r = await first<{ cursor: string | null }>(sql`select cursor from fin_connections where id = ${connectionId}`);
  return r?.cursor ? (JSON.parse(r.cursor) as CsvCursor) : null;
}
