// One-time idempotent, chunked, resumable, reversible backfill of historical transfer classifications.
// Reads/writes internal state only in fin_settings (never fin_data, which is exposed via agent_data).
import { all, batch, first, inList, json, sql, type Sql } from "./db";
import { getSetting } from "./settings";
import {
  collectInvestmentInstitutions,
  detectTransferPairIds,
  isValidIsoDate,
  looksLikeTransfer,
  shiftIsoDate,
  type AccountInstitutionInput,
  type PairTx,
} from "./transfers";

export const TRANSFER_CLASSIFIER_VERSION = 1;
export const DEFAULT_WINDOW_DAYS = 90;
export const DEFAULT_MAX_CHUNKS_PER_RUN = 4;

const PADDING_DAYS = 3;
const LEASE_MS = 2 * 60_000;
const ID_BATCH_SIZE = 5000;

export const VERSION_KEY = "transfer_classifier_v";
export const CURSOR_KEY = "transfer_backfill_cursor";
export const LEASE_KEY = "transfer_backfill_lease";
export const logKey = (version: number) => `transfer_backfill_v${version}_log`;
export const logShardKey = (version: number, shardIndex: number) =>
  `${logKey(version)}:${String(shardIndex).padStart(4, "0")}`;

export { isValidIsoDate };

export type BackfillCursor = {
  version: number;
  nextDate: string;
};

export type BackfillLog = {
  version: number;
  to_transfer: string[];
  to_spending: string[];
};

export type BackfillOptions = {
  windowDays?: number;
  maxChunks?: number;
  version?: number;
};

export type BackfillResult = {
  done: boolean;
  skipped: boolean;
  toTransfer: number;
  toSpending: number;
  chunks: number;
};

export type RevertResult = {
  revertedFromTransfer: number;
  revertedFromSpending: number;
};

const chunks = <T>(xs: T[], n: number) =>
  Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

function sumChanges(results: { meta?: { changes?: number } }[], indices: number[]): number {
  return indices.reduce((sum, idx) => sum + Number(results[idx]?.meta?.changes ?? 0), 0);
}

function upsertSettingSql(key: string, value: unknown): Sql {
  return sql`
    insert into fin_settings (key, value) values (${key}, ${json(value)})
    on conflict (key) do update set value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`;
}

function parseSetting<T>(raw: string | null | undefined): T | undefined {
  if (raw == null) return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

async function acquireLease(leaseId: string, now: number): Promise<boolean> {
  const row = await first<{ key: string }>(sql`
    insert into fin_settings (key, value) values (${LEASE_KEY}, ${json({ id: leaseId, until: now + LEASE_MS })})
    on conflict (key) do update set
      value = excluded.value,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
    where (case when json_valid(fin_settings.value)
      then coalesce(cast(json_extract(fin_settings.value, '$.until') as integer), 0)
      else 0 end) < ${now}
    returning key`);
  return !!row;
}

async function releaseLease(leaseId: string): Promise<void> {
  await batch([
    sql`
      delete from fin_settings
      where key = ${LEASE_KEY}
        and json_valid(value)
        and json_extract(value, '$.id') = ${leaseId}`,
  ]);
}

function isNonBlankRealMerchant(merchant: string | null | undefined): boolean {
  const trimmed = (merchant ?? "").trim();
  return trimmed !== "" && trimmed.toLowerCase() !== "unknown";
}

async function loadValidDateBounds(): Promise<{ minDate: string; maxDate: string } | null> {
  const bounds = await first<{ min_date: string | null; max_date: string | null }>(sql`
    select min(date) as min_date, max(date) as max_date
    from fin_transactions
    where date glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'`);
  const minDate = bounds?.min_date ?? null;
  const maxDate = bounds?.max_date ?? null;
  if (minDate == null || maxDate == null) return null;
  if (isValidIsoDate(minDate) && isValidIsoDate(maxDate)) {
    return { minDate, maxDate };
  }
  const distinct = await all<{ date: string }>(sql`
    select distinct date from fin_transactions
    where date glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'`);
  const valid = distinct.map((r) => r.date).filter(isValidIsoDate).sort();
  if (!valid.length) return null;
  return { minDate: valid[0], maxDate: valid[valid.length - 1] };
}

async function evaluateWindow(
  windowStart: string,
  windowEnd: string,
  investmentInstitutions: readonly string[],
): Promise<{ toTransfer: string[]; toSpending: string[] }> {
  const paddedStart = shiftIsoDate(windowStart, -PADDING_DAYS);
  const paddedEnd = shiftIsoDate(windowEnd, PADDING_DAYS);

  const rawRows = await all<PairTx>(sql`
    select t.id, t.account_id, a.type as account_type, coalesce(t.currency, a.currency) as currency,
           t.date, t.amount_cents, t.merchant, t.description, t.category_provider, t.category_detailed,
           t.payment_channel, t.is_transfer, t.is_transfer_rule
    from fin_transactions t
    join fin_accounts a on a.id = t.account_id
    where t.date glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
      and t.date between ${paddedStart} and ${paddedEnd}`);
  const rows = rawRows.filter((t) => isValidIsoDate(t.date));

  const evaluatedTarget = new Map<string, 0 | 1>();
  const evaluatedRows: PairTx[] = rows.map((t) => {
    const orig: 0 | 1 = t.is_transfer === 1 ? 1 : 0;
    let next: 0 | 1 = orig;

    if (t.is_transfer_rule == null) {
      const checkInput = {
        category: t.category_provider,
        categoryDetailed: t.category_detailed,
        merchant: t.merchant,
        description: t.description,
        accountType: t.account_type,
        investmentInstitutions,
      };

      // Finding 6a: TRANSFER_OUT with TRANSFER_OUT_OTHER_TRANSFER_OUT (or no detailed category) on a real merchant.
      if (
        orig === 1 &&
        t.category_provider === "TRANSFER_OUT" &&
        (t.category_detailed == null || t.category_detailed === "TRANSFER_OUT_OTHER_TRANSFER_OUT") &&
        isNonBlankRealMerchant(t.merchant) &&
        !looksLikeTransfer(checkInput)
      ) {
        next = 0;
      } else if (orig === 0 && looksLikeTransfer(checkInput)) {
        // Finding 2: brokerage transfers, card autopays, and known transfer patterns.
        next = 1;
      }
    }

    evaluatedTarget.set(t.id, next);
    return { ...t, is_transfer: next };
  });

  // Finding 1: run cross-account pair detection with the re-evaluated transfer flags across the padded window.
  const pairIds = detectTransferPairIds(evaluatedRows);

  const toTransfer: string[] = [];
  const toSpending: string[] = [];
  for (const t of rows) {
    if (t.date < windowStart || t.date > windowEnd) continue;
    if (t.is_transfer_rule != null) continue;
    const orig: 0 | 1 = t.is_transfer === 1 ? 1 : 0;
    let target = evaluatedTarget.get(t.id) ?? orig;
    if (pairIds.has(t.id)) target = 1;

    if (orig === 0 && target === 1) toTransfer.push(t.id);
    else if (orig === 1 && target === 0) toSpending.push(t.id);
  }

  return { toTransfer, toSpending };
}

/**
 * Reclassify historical fin_transactions in bounded, resumable date windows.
 * Short-circuits in a single settings lookup once transfer_classifier_v >= targetVersion.
 */
export async function reclassifyExistingTransfers(opts: BackfillOptions = {}): Promise<BackfillResult> {
  const targetVersion =
    typeof opts.version === "number" && Number.isFinite(opts.version)
      ? opts.version
      : TRANSFER_CLASSIFIER_VERSION;
  const windowDays =
    typeof opts.windowDays === "number" && Number.isFinite(opts.windowDays)
      ? Math.max(1, Math.floor(opts.windowDays))
      : DEFAULT_WINDOW_DAYS;
  const maxChunks =
    typeof opts.maxChunks === "number" && Number.isFinite(opts.maxChunks)
      ? Math.max(1, Math.floor(opts.maxChunks))
      : DEFAULT_MAX_CHUNKS_PER_RUN;

  const currentVersion = await getSetting<number>(VERSION_KEY);
  if (typeof currentVersion === "number" && currentVersion >= targetVersion) {
    return { done: true, skipped: true, toTransfer: 0, toSpending: 0, chunks: 0 };
  }

  const leaseId = crypto.randomUUID();
  if (!(await acquireLease(leaseId, Date.now()))) {
    return { done: false, skipped: true, toTransfer: 0, toSpending: 0, chunks: 0 };
  }

  try {
    const lKey = logKey(targetVersion);
    const shardPrefix = `${lKey}:`;
    const settingsRows = await all<{ key: string; value: string | null }>(sql`
      select key, value from fin_settings
      where key in ${inList([VERSION_KEY, CURSOR_KEY])} or key like ${shardPrefix + "%"}`);
    const settingsMap = new Map(settingsRows.map((r) => [r.key, r.value]));

    const latestVersion = parseSetting<number>(settingsMap.get(VERSION_KEY));
    if (typeof latestVersion === "number" && latestVersion >= targetVersion) {
      return { done: true, skipped: true, toTransfer: 0, toSpending: 0, chunks: 0 };
    }

    const bounds = await loadValidDateBounds();
    if (!bounds) {
      await batch([
        upsertSettingSql(VERSION_KEY, targetVersion),
        sql`delete from fin_settings where key = ${CURSOR_KEY}`,
      ]);
      console.log(`[transfer-backfill] v${targetVersion} chunk(s)=0 done=true flipped_to_transfer=0 flipped_to_spending=0`);
      return { done: true, skipped: false, toTransfer: 0, toSpending: 0, chunks: 0 };
    }

    const { minDate, maxDate } = bounds;
    const rawCursor = parseSetting<BackfillCursor>(settingsMap.get(CURSOR_KEY));
    let cursorDate =
      rawCursor &&
      typeof rawCursor === "object" &&
      rawCursor.version === targetVersion &&
      isValidIsoDate(rawCursor.nextDate)
        ? rawCursor.nextDate
        : minDate;
    if (cursorDate < minDate) cursorDate = minDate;

    if (cursorDate > maxDate) {
      await batch([
        upsertSettingSql(VERSION_KEY, targetVersion),
        sql`delete from fin_settings where key = ${CURSOR_KEY}`,
      ]);
      console.log(`[transfer-backfill] v${targetVersion} chunk(s)=0 done=true flipped_to_transfer=0 flipped_to_spending=0`);
      return { done: true, skipped: false, toTransfer: 0, toSpending: 0, chunks: 0 };
    }

    let nextShardIndex = 0;
    for (const r of settingsRows) {
      if (!r.key.startsWith(shardPrefix)) continue;
      const suffix = r.key.slice(shardPrefix.length);
      if (/^\d+$/.test(suffix)) {
        const idx = Number(suffix);
        if (Number.isSafeInteger(idx) && idx >= nextShardIndex) {
          nextShardIndex = idx + 1;
        }
      }
    }

    const allAccts = await all<AccountInstitutionInput>(sql`
      select a.connection_id, a.name, a.type, c.institution_name, c.status
      from fin_accounts a join fin_connections c on c.id = a.connection_id`);
    const investmentInstitutions = collectInvestmentInstitutions(allAccts);

    let chunksProcessed = 0;
    let totalToTransfer = 0;
    let totalToSpending = 0;
    let done = false;

    while (chunksProcessed < maxChunks && cursorDate <= maxDate) {
      const windowStart = cursorDate;
      const rawEnd = shiftIsoDate(windowStart, windowDays - 1);
      const windowEnd = rawEnd > maxDate ? maxDate : rawEnd;
      const isLastChunk = windowEnd >= maxDate;
      const nextDate = shiftIsoDate(windowEnd, 1);

      const { toTransfer, toSpending } = await evaluateWindow(windowStart, windowEnd, investmentInstitutions);

      const stmts: Sql[] = [];
      const toTransferStmtIndices: number[] = [];
      const toSpendingStmtIndices: number[] = [];

      for (const part of chunks(toTransfer, ID_BATCH_SIZE)) {
        toTransferStmtIndices.push(stmts.length);
        stmts.push(sql`
          update fin_transactions set is_transfer = 1
          where id in ${inList(part)} and is_transfer_rule is null and is_transfer = 0`);
      }
      for (const part of chunks(toSpending, ID_BATCH_SIZE)) {
        toSpendingStmtIndices.push(stmts.length);
        stmts.push(sql`
          update fin_transactions set is_transfer = 0
          where id in ${inList(part)} and is_transfer_rule is null and is_transfer = 1`);
      }

      if (toTransfer.length || toSpending.length) {
        const toTransferParts = chunks(toTransfer, ID_BATCH_SIZE);
        const toSpendingParts = chunks(toSpending, ID_BATCH_SIZE);
        const shardCount = Math.max(toTransferParts.length, toSpendingParts.length);
        for (let i = 0; i < shardCount; i++) {
          stmts.push(
            upsertSettingSql(logShardKey(targetVersion, nextShardIndex++), {
              version: targetVersion,
              to_transfer: toTransferParts[i] ?? [],
              to_spending: toSpendingParts[i] ?? [],
            } satisfies BackfillLog),
          );
        }
      }

      if (isLastChunk) {
        stmts.push(sql`delete from fin_settings where key = ${CURSOR_KEY}`);
        stmts.push(upsertSettingSql(VERSION_KEY, targetVersion));
      } else {
        stmts.push(
          upsertSettingSql(CURSOR_KEY, {
            version: targetVersion,
            nextDate,
          } satisfies BackfillCursor),
        );
      }

      const leaseRenewIdx = stmts.length;
      stmts.push(sql`
        update fin_settings
        set value = ${json({ id: leaseId, until: Date.now() + LEASE_MS })},
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
        where key = ${LEASE_KEY}
          and json_valid(value)
          and json_extract(value, '$.id') = ${leaseId}`);

      const results = await batch(stmts);
      chunksProcessed++;
      totalToTransfer += sumChanges(results, toTransferStmtIndices);
      totalToSpending += sumChanges(results, toSpendingStmtIndices);

      if (isLastChunk) {
        done = true;
        break;
      }
      if (Number(results[leaseRenewIdx]?.meta?.changes ?? 0) === 0) {
        break;
      }
      cursorDate = nextDate;
    }

    if (done || totalToTransfer > 0 || totalToSpending > 0) {
      console.log(
        `[transfer-backfill] v${targetVersion} chunk(s)=${chunksProcessed} done=${done} flipped_to_transfer=${totalToTransfer} flipped_to_spending=${totalToSpending}`,
      );
    }

    return {
      done,
      skipped: false,
      toTransfer: totalToTransfer,
      toSpending: totalToSpending,
      chunks: chunksProcessed,
    };
  } finally {
    await releaseLease(leaseId).catch((e) => {
      console.error("[transfer-backfill] lease release failed:", (e as Error).message);
    });
  }
}

/**
 * Revert all changes recorded by a transfer backfill version (respecting is_transfer_rule)
 * and clear its version marker, cursor, and audit log shards from fin_settings.
 */
export async function revertTransferBackfill(
  version = TRANSFER_CLASSIFIER_VERSION,
): Promise<RevertResult> {
  const leaseId = crypto.randomUUID();
  if (!(await acquireLease(leaseId, Date.now()))) {
    throw new Error("Cannot revert transfer backfill while another backfill holds an active lease.");
  }

  try {
    const legacyKey = logKey(version);
    const prefix = `${legacyKey}:`;
    const logRows = await all<{ key: string; value: string | null }>(sql`
      select key, value from fin_settings
      where key = ${legacyKey} or key like ${prefix + "%"}`);
    const matchedRows = logRows
      .filter((r) => r.key === legacyKey || r.key.startsWith(prefix))
      .sort((a, b) => a.key.localeCompare(b.key));

    const toTransferSet = new Set<string>();
    const toSpendingSet = new Set<string>();
    for (const row of matchedRows) {
      const parsed = parseSetting<BackfillLog>(row.value);
      if (!parsed || typeof parsed !== "object" || parsed.version !== version) continue;
      if (Array.isArray(parsed.to_transfer)) {
        for (const id of parsed.to_transfer) {
          if (typeof id === "string") toTransferSet.add(id);
        }
      }
      if (Array.isArray(parsed.to_spending)) {
        for (const id of parsed.to_spending) {
          if (typeof id === "string") toSpendingSet.add(id);
        }
      }
    }

    const stmts: Sql[] = [];
    const fromTransferStmtIndices: number[] = [];
    const fromSpendingStmtIndices: number[] = [];

    for (const part of chunks([...toTransferSet], ID_BATCH_SIZE)) {
      fromTransferStmtIndices.push(stmts.length);
      stmts.push(sql`
        update fin_transactions set is_transfer = 0
        where id in ${inList(part)} and is_transfer_rule is null and is_transfer = 1`);
    }
    for (const part of chunks([...toSpendingSet], ID_BATCH_SIZE)) {
      fromSpendingStmtIndices.push(stmts.length);
      stmts.push(sql`
        update fin_transactions set is_transfer = 1
        where id in ${inList(part)} and is_transfer_rule is null and is_transfer = 0`);
    }

    const keysToDelete = [CURSOR_KEY, ...matchedRows.map((r) => r.key)];
    stmts.push(sql`delete from fin_settings where key in ${inList(keysToDelete)}`);
    stmts.push(sql`
      delete from fin_settings
      where key = ${VERSION_KEY}
        and (not json_valid(value) or cast(json_extract(value, '$') as integer) <= ${version})`);
    stmts.push(sql`
      delete from fin_settings
      where key = ${LEASE_KEY}
        and json_valid(value)
        and json_extract(value, '$.id') = ${leaseId}`);

    const results = await batch(stmts);
    const revertedFromTransfer = sumChanges(results, fromTransferStmtIndices);
    const revertedFromSpending = sumChanges(results, fromSpendingStmtIndices);

    console.log(
      `[transfer-backfill] revert v${version} reverted_from_transfer=${revertedFromTransfer} reverted_from_spending=${revertedFromSpending}`,
    );
    return { revertedFromTransfer, revertedFromSpending };
  } finally {
    await releaseLease(leaseId).catch((e) => {
      console.error("[transfer-backfill] lease release failed:", (e as Error).message);
    });
  }
}
