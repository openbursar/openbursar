// Deterministic transaction ids for CSV rows, so re-importing an overlapping file never duplicates.
// id = sha256(date | amount in cents | normalised description | occurrence index), where the occurrence index
// counts identical (date, amount, description) rows within THIS file, in file order. Two real purchases that
// look identical (two $4.50 coffees on one day) therefore get different ids, and the same two rows in an
// overlapping export get the same two ids again.
import { createHash } from "node:crypto";
import { normalizeDescription, type NormRow } from "./map";

export type IdRow = NormRow & { externalId: string };

export function csvExternalId(date: string, amount: number, description: string, occurrence: number): string {
  const key = `${date}|${Math.round(amount * 100)}|${normalizeDescription(description)}|${occurrence}`;
  return "csv_" + createHash("sha256").update(key).digest("hex").slice(0, 32);
}

export function withExternalIds(rows: NormRow[]): IdRow[] {
  const seen = new Map<string, number>();
  return rows.map((r) => {
    const base = `${r.date}|${Math.round(r.amount * 100)}|${normalizeDescription(r.description)}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return { ...r, externalId: csvExternalId(r.date, r.amount, r.description, n) };
  });
}
