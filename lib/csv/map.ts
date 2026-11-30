// Column detection, number/date parsing and row normalisation for CSV imports.
// Pure (no node APIs) so the mapping UI can reuse the exact same parsers for its preview; the server
// re-runs everything on the uploaded file and is the only source of truth.
import { mapCategory } from "./categorize";

export type DateFormat = "ymd" | "mdy" | "dmy" | "named";

export type Mapping = {
  hasHeader: boolean;
  date: number;
  description: number;
  /** One signed amount column ... */
  amount?: number | null;
  /** ... or separate money-out / money-in columns. */
  debit?: number | null;
  credit?: number | null;
  /** Optional column holding "debit"/"credit" for exports with an unsigned amount (Mint). */
  typeColumn?: number | null;
  category?: number | null;
  balance?: number | null;
  dateFormat: DateFormat;
  /** Amount column only: positive numbers are money OUT (credit-card exports). */
  positiveIsOut: boolean;
  /** Balance column shows amounts owed as negative numbers (credit/loan accounts): negate it. */
  negateBalance: boolean;
};

// ---------- numbers ----------

const CURRENCY_NOISE = /[$€£¥₹₩₽₺₪฿]|\b(?:USD|EUR|GBP|CAD|AUD|JPY|CHF|CNY|INR|MXN|BRL|NZD|SEK|NOK|DKK|PLN)\b/gi;

/** Parse "$1,234.56", "(12.34)", "-12.34", "12.34-", "1.234,56", "12,34", "1 234,56 €", "12.34 CR". null if not a number. */
export function parseAmount(input: string | null | undefined): number | null {
  if (input == null) return null;
  let s = String(input).replace(/[   ]/g, " ").trim();
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  s = s.replace(CURRENCY_NOISE, "").trim();
  const dc = s.match(/\s*\b(CR|DR)\.?$/i);
  if (dc) { if (dc[1].toUpperCase() === "DR") neg = !neg; s = s.slice(0, dc.index).trim(); }
  if (s.startsWith("-") || s.startsWith("−")) { neg = !neg; s = s.slice(1).trim(); }
  else if (s.startsWith("+")) s = s.slice(1).trim();
  if (s.endsWith("-") || s.endsWith("−")) { neg = !neg; s = s.slice(0, -1).trim(); }
  if (s.startsWith("(") && s.endsWith(")")) { neg = !neg; s = s.slice(1, -1).trim(); }
  s = s.replace(/\s/g, "");
  if (!/^\d[\d.,']*$|^[.,]\d+$/.test(s)) return null;
  s = s.replace(/'/g, "");
  const lastDot = s.lastIndexOf("."), lastComma = s.lastIndexOf(",");
  let normalized: string;
  if (lastDot >= 0 && lastComma >= 0) {
    // Both present: whichever comes last is the decimal separator.
    const dec = lastDot > lastComma ? "." : ",";
    const thou = dec === "." ? "," : ".";
    normalized = s.split(thou).join("").replace(dec, ".");
  } else if (lastComma >= 0) {
    // Only commas: "1,234" / "1,234,567" are thousands; "12,34" / "0,5" are decimals.
    normalized = /^\d{1,3}(,\d{3})+$/.test(s) ? s.replace(/,/g, "") : /^\d*,\d{1,2}$|^\d*,\d{4,}$/.test(s) ? s.replace(",", ".") : "";
  } else if (lastDot >= 0) {
    normalized = /^\d{1,3}(\.\d{3}){2,}$/.test(s) ? s.replace(/\./g, "") : /^\d*\.\d+$/.test(s) ? s : "";
  } else normalized = s;
  if (!normalized || !/^\d*\.?\d+$/.test(normalized)) return null;
  const n = Number(normalized);
  if (!Number.isFinite(n) || n > 1e12) return null;
  const v = Math.round(n * 100) / 100;
  return neg ? -v : v;
}

// ---------- dates ----------

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function valid(y: number, m: number, d: number): string | null {
  if (!(y >= 1900 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}
const fullYear = (y: number, digits: number) => (digits === 2 ? (y < 70 ? 2000 + y : 1900 + y) : y);

/** Strip a trailing time ("2024-03-05 14:22", "2024-03-05T14:22:00Z", "3/5/2024 2:22 PM"). */
const stripTime = (s: string) => s.trim().replace(/[T\s]+\d{1,2}:\d{2}(:\d{2}(\.\d+)?)?\s*(am|pm)?\s*(z|[+-]\d{2}:?\d{2})?$/i, "").trim();

const NUMERIC_DATE = /^(\d{1,4})[/.\-](\d{1,2})[/.\-](\d{1,4})$/;

/** Classify one date string into the formats it could be. */
export function dateCandidates(raw: string): DateFormat[] {
  const s = stripTime(raw);
  const m = s.match(NUMERIC_DATE);
  if (m) {
    const out: DateFormat[] = [];
    const [a, b, c] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (m[1].length === 4) { if (valid(a, b, c)) out.push("ymd"); return out; }
    if (m[3].length === 4 || m[3].length === 2) {
      const y = fullYear(c, m[3].length);
      if (valid(y, a, b)) out.push("mdy");
      if (valid(y, b, a)) out.push("dmy");
    }
    return out;
  }
  return parseNamed(s) ? ["named"] : [];
}

function parseNamed(s: string): string | null {
  // "Jan 5, 2024", "January 5 2024", "5 Jan 2024", "05-Jan-2024", "5-Jan-24"
  const a = s.match(/^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{2,4})$/);
  const b = s.match(/^(\d{1,2})(?:st|nd|rd|th)?[\s\-.]+([A-Za-z]{3,9})\.?[\s\-.,]+(\d{2,4})$/);
  let mon: string, day: string, yr: string;
  if (a) [, mon, day, yr] = a; else if (b) [, day, mon, yr] = b; else return null;
  const mi = MONTHS.indexOf(mon.slice(0, 3).toLowerCase());
  if (mi < 0) return null;
  return valid(fullYear(Number(yr), yr.length), mi + 1, Number(day));
}

/** Parse with an explicit format. Returns YYYY-MM-DD or null. */
export function parseDate(raw: string | null | undefined, fmt: DateFormat): string | null {
  if (!raw) return null;
  const s = stripTime(String(raw));
  if (fmt === "named") return parseNamed(s);
  const m = s.match(NUMERIC_DATE);
  if (!m) return null;
  const [a, b, c] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (fmt === "ymd") return m[1].length === 4 ? valid(a, b, c) : null;
  if (m[3].length !== 4 && m[3].length !== 2) return null;
  const y = fullYear(c, m[3].length);
  return fmt === "mdy" ? valid(y, a, b) : valid(y, b, a);
}

export type DateColumnInfo = {
  /** Formats under which EVERY non-empty value parses. */
  formats: DateFormat[];
  /** Fraction of non-empty values that look like some date at all. */
  dateLike: number;
};

export function analyzeDateColumn(values: string[]): DateColumnInfo {
  const vals = values.map((v) => v.trim()).filter(Boolean);
  if (!vals.length) return { formats: [], dateLike: 0 };
  const counts: Record<DateFormat, number> = { ymd: 0, mdy: 0, dmy: 0, named: 0 };
  let like = 0;
  for (const v of vals) {
    const c = dateCandidates(v);
    if (c.length) like++;
    for (const f of c) counts[f]++;
  }
  // Tolerate a few junk rows (e.g. a trailing "Total" line): a format counts if >= 98% of values parse under it.
  const formats = (Object.keys(counts) as DateFormat[]).filter((f) => counts[f] / vals.length >= 0.98);
  return { formats, dateLike: like / vals.length };
}

// ---------- column detection ----------

export type ColumnInfo = {
  index: number; name: string;
  dateFormats: DateFormat[]; dateLike: number;
  numeric: number;            // fraction of non-empty values that parse as an amount
  positive: number;           // among numeric values: fraction > 0
  negative: number;           // fraction < 0
  filled: number;             // fraction of rows with a value
  textual: number;            // fraction of non-empty values containing letters (and not numeric)
  typeLike: boolean;          // values are mostly debit/credit words
};

export function analyzeColumns(header: string[], body: string[][]): ColumnInfo[] {
  return header.map((name, index) => {
    const vals = body.map((r) => (r[index] ?? "").trim());
    const nonEmpty = vals.filter(Boolean);
    const d = analyzeDateColumn(nonEmpty);
    const nums = nonEmpty.map(parseAmount).filter((x): x is number => x !== null);
    const n = Math.max(nonEmpty.length, 1);
    const letters = nonEmpty.filter((v) => /[A-Za-z]/.test(v) && parseAmount(v) === null).length;
    const typeWords = nonEmpty.filter((v) => /^(debit|credit|dr|cr)$/i.test(v)).length;
    return {
      index, name, dateFormats: d.formats, dateLike: d.dateLike,
      numeric: nums.length / n, positive: nums.filter((x) => x > 0).length / Math.max(nums.length, 1),
      negative: nums.filter((x) => x < 0).length / Math.max(nums.length, 1),
      filled: nonEmpty.length / Math.max(vals.length, 1), textual: letters / n, typeLike: typeWords / n > 0.8,
    };
  });
}

const H = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();

/** Does this row look like data rather than a header? (first cell is a date and some cell is a number) */
export function looksLikeData(row: string[]): boolean {
  return row.some((c) => dateCandidates(c).length > 0) && row.some((c) => /\d/.test(c) && parseAmount(c) !== null);
}

export function detectMapping(header: string[], body: string[][], hasHeader: boolean): { mapping: Mapping; columns: ColumnInfo[]; issues: string[] } {
  const columns = analyzeColumns(header, body);
  const taken = new Set<number>();
  const take = (i: number) => { if (i >= 0) taken.add(i); return i >= 0 ? i : null; };
  const pick = (tests: RegExp[], ok: (c: ColumnInfo) => boolean = () => true) => {
    const hs = header.map(H);
    if (hasHeader) {
      for (const t of tests) {
        const i = hs.findIndex((h, idx) => !taken.has(idx) && t.test(h) && ok(columns[idx]));
        if (i >= 0) return take(i);
      }
    }
    return null;
  };

  const isDate = (c: ColumnInfo) => c.dateLike >= 0.9;
  let date = pick([/^(transaction |trans |posted? |posting |booking |settlement )?date$/, /^date/, /\bdate\b/], isDate);
  if (date === null) { const i = columns.findIndex((c) => !taken.has(c.index) && isDate(c)); date = take(i); }

  const isNum = (c: ColumnInfo) => c.numeric >= 0.8 && c.dateLike < 0.5;
  const balance = pick([/^(running |ending |available )?balance$/, /balance/], (c) => isNum(c));
  const debit = pick([/^(debit|debits|withdrawals?|money out|paid out|outflow|amount debit|debit amount|charges?)$/, /^(withdrawal|debit|outflow|paid out|money out)/], (c) => c.numeric > 0.1 || c.filled < 0.9);
  const credit = pick([/^(credit|credits|deposits?|money in|paid in|inflow|amount credit|credit amount)$/, /^(deposit|credit|inflow|paid in|money in)/], (c) => c.numeric > 0.1 || c.filled < 0.9);
  let amount: number | null = null;
  let typeColumn: number | null = null;
  if (debit === null || credit === null) {
    // If only one of debit/credit matched it is probably a lone amount column.
    const lone = debit ?? credit;
    if (lone !== null) taken.delete(lone);
    amount = pick([/^(transaction )?amount$/, /amount/, /^value$/, /^sum$/], isNum);
    if (amount === null && lone !== null) amount = take(lone);
    if (amount === null) {
      const i = columns.findIndex((c) => !taken.has(c.index) && isNum(c) && c.index !== balance);
      amount = take(i);
    }
  }
  const split = debit !== null && credit !== null && amount === null;
  if (!split && amount !== null) typeColumn = pick([/^(transaction )?type$/, /^(debit credit|dr cr)$/], (c) => c.typeLike);
  const category = pick([/^category$/, /^(main |primary )?categor/, /^(budget )?category group$/, /^label/], (c) => c.textual > 0.5 || c.filled < 0.5);
  let description = pick([/^description$/, /^(transaction )?description$/, /^(payee|merchant|merchant name|name|details?|narrative|memo|reference|transaction details?|original description)$/, /descri|payee|merchant|narrat|memo|details?/], (c) => c.textual > 0.5);
  if (description === null) {
    const best = columns.filter((c) => !taken.has(c.index) && c.textual > 0.5).sort((a, b) => b.filled - a.filled)[0];
    description = take(best ? best.index : -1);
  }

  const issues: string[] = [];
  if (date === null) issues.push("Couldn't find a date column.");
  if (description === null) issues.push("Couldn't find a description column.");
  if (amount === null && !split) issues.push("Couldn't find an amount column (or separate debit and credit columns).");

  // Date format: pick the unambiguous one when there is exactly one; else default to the first candidate.
  const dc = date !== null ? columns[date] : null;
  let dateFormat: DateFormat = dc?.dateFormats[0] ?? "ymd";
  if (dc && dc.dateFormats.includes("ymd")) dateFormat = "ymd";
  else if (dc && dc.dateFormats.includes("named")) dateFormat = "named";

  // Sign guess: a lone amount column that is >=75% positive is very likely a card export with spend positive.
  const ac = amount !== null ? columns[amount] : null;
  const positiveIsOut = !!ac && typeColumn === null && ac.numeric > 0.8 && ac.positive >= 0.75 && body.length >= 5;

  const mapping: Mapping = {
    hasHeader, date: date ?? 0, description: description ?? 0, amount: split ? null : amount, debit: split ? debit : null,
    credit: split ? credit : null, typeColumn, category, balance, dateFormat, positiveIsOut, negateBalance: false,
  };
  return { mapping, columns, issues };
}

/** Is `m` internally consistent against a table with `width` columns? Returns a message or null. */
export function validateMapping(m: Mapping, width: number): string | null {
  const idx = (n: number | null | undefined) => n === null || n === undefined || (Number.isInteger(n) && n >= 0 && n < width);
  if (![m.date, m.description, m.amount, m.debit, m.credit, m.typeColumn, m.category, m.balance].every(idx)) return "Column choice is out of range.";
  if (m.amount == null && (m.debit == null || m.credit == null)) return "Choose an amount column, or both a debit and a credit column.";
  if (m.amount != null && (m.debit != null || m.credit != null)) return "Use either one amount column or separate debit/credit columns, not both.";
  if (!["ymd", "mdy", "dmy", "named"].includes(m.dateFormat)) return "Unknown date format.";
  return null;
}

// ---------- normalisation ----------

export type NormRow = {
  /** 1-based line in the file's data rows (for error messages). */
  line: number;
  date: string; amount: number; description: string;
  category: string | null; isTransfer: boolean; categoryText: string | null;
  balance: number | null;
};
export type Skipped = { line: number; reason: string };

export type Normalized = {
  rows: NormRow[];
  skipped: Skipped[];
  total: number;                 // data rows seen
  firstDate: string | null; lastDate: string | null;
};

export const cleanDescription = (s: string) => s.replace(/\s+/g, " ").trim();
/** Key used for dedupe: lowercase, whitespace-collapsed. */
export const normalizeDescription = (s: string) => cleanDescription(s).toLowerCase();

export function normalizeRows(body: string[][], m: Mapping): Normalized {
  const rows: NormRow[] = [];
  const skipped: Skipped[] = [];
  let firstDate: string | null = null, lastDate: string | null = null;
  const cell = (r: string[], i: number | null | undefined) => (i == null ? "" : (r[i] ?? "").trim());
  body.forEach((r, k) => {
    const line = k + 1;
    const date = parseDate(cell(r, m.date), m.dateFormat);
    if (!date) { skipped.push({ line, reason: cell(r, m.date) ? `unreadable date "${cell(r, m.date).slice(0, 30)}"` : "no date" }); return; }
    let amount: number | null;
    if (m.amount != null) {
      amount = parseAmount(cell(r, m.amount));
      if (amount !== null) {
        const t = m.typeColumn != null ? cell(r, m.typeColumn).toLowerCase() : "";
        if (t) {
          // Unsigned amount + a debit/credit word column.
          const out = /^(debit|dr|withdrawal|sale|purchase|payment out)$/.test(t);
          const inn = /^(credit|cr|deposit)$/.test(t);
          if (out) amount = -Math.abs(amount); else if (inn) amount = Math.abs(amount);
        } else if (m.positiveIsOut) amount = -amount;
      }
    } else {
      const d = parseAmount(cell(r, m.debit)), c = parseAmount(cell(r, m.credit));
      amount = d === null && c === null ? null : -Math.abs(d ?? 0) + Math.abs(c ?? 0);
    }
    if (amount === null) { skipped.push({ line, reason: "no amount" }); return; }
    if (amount === 0 && !cell(r, m.description)) { skipped.push({ line, reason: "empty row" }); return; }
    const description = cleanDescription(cell(r, m.description)) || "(no description)";
    const catText = cell(r, m.category) || null;
    const guess = mapCategory(catText, amount);
    let balance = m.balance != null ? parseAmount(cell(r, m.balance)) : null;
    if (balance !== null && m.negateBalance) balance = -balance;
    rows.push({ line, date, amount, description, category: guess.category, isTransfer: guess.transfer, categoryText: catText, balance });
    if (!firstDate || date < firstDate) firstDate = date;
    if (!lastDate || date > lastDate) lastDate = date;
  });
  return { rows, skipped, total: body.length, firstDate, lastDate };
}

/** Per-day closing balance from a balance column. A day's closing balance is the balance on the file's LAST row
 *  of that day in chronological order; chronological order is inferred from the file (newest-first vs oldest-first). */
export function closingBalances(rows: NormRow[]): { date: string; current: number }[] {
  const withBal = rows.filter((r) => r.balance !== null);
  if (!withBal.length) return [];
  // Newest-first files list later dates earlier; compare first and last dated rows.
  let down = 0, up = 0;
  for (let i = 1; i < withBal.length; i++) {
    if (withBal[i].date < withBal[i - 1].date) down++; else if (withBal[i].date > withBal[i - 1].date) up++;
  }
  const descending = down > up;
  const byDate = new Map<string, number>();
  const ordered = descending ? [...withBal].reverse() : withBal;
  for (const r of ordered) byDate.set(r.date, r.balance as number); // later chronological rows overwrite
  return [...byDate].map(([date, current]) => ({ date, current })).sort((a, b) => a.date.localeCompare(b.date));
}
