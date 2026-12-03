// Every number and date shown in the UI goes through here (docs/ui-design.md §3).
const MINUS = "−";
const LOCALE = "en-US";

function fmt(n: number, currency: string, digits: number) {
  return new Intl.NumberFormat(LOCALE, {
    style: "currency", currency, currencyDisplay: "narrowSymbol", minimumFractionDigits: digits, maximumFractionDigits: digits,
  }).format(Math.abs(n));
}

function withCode(abs: string, currency: string, base: string) {
  // Non-base currencies show the ISO code instead of a symbol: "1,204.00 EUR".
  if (currency === base) return abs;
  return `${abs.replace(/[^\d.,]/g, "")} ${currency}`;
}

export type MoneyParts = { sign: string; whole: string; cents: string; code: string };

/** Split a formatted amount into sign, whole (with symbol for base currency), cents (with decimal), and ISO code (for non-base). */
export function moneyParts(
  n: number | null | undefined,
  opts: { currency?: string | null; base?: string; sign?: "auto" | "always" } = {},
): MoneyParts {
  if (n == null || Number.isNaN(n)) return { sign: "", whole: "—", cents: "", code: "" };
  const currency = opts.currency ?? opts.base ?? "USD";
  const base = opts.base ?? currency;
  const nf = new Intl.NumberFormat(LOCALE, { style: "currency", currency, currencyDisplay: "narrowSymbol" });
  const digits = nf.resolvedOptions().maximumFractionDigits ?? 2;
  const eps = 0.5 * 10 ** -digits;
  const sign = n < 0 && Math.abs(n) >= eps ? MINUS : opts.sign === "always" && n >= eps ? "+" : "";
  let whole = "";
  let cents = "";
  for (const p of nf.formatToParts(Math.abs(n))) {
    if (p.type === "currency") {
      if (currency === base) whole += p.value;
    } else if (p.type === "decimal" || p.type === "fraction") {
      cents += p.value;
    } else if (currency === base || p.type !== "literal") {
      whole += p.value;
    }
  }
  return { sign, whole, cents, code: currency === base ? "" : currency };
}

/** Full precision: −$1,912.85, +$3,120.00 (sign: "auto" shows − only; "always" shows + too). */
export function money(n: number | null | undefined, opts: { currency?: string | null; base?: string; sign?: "auto" | "always" } = {}) {
  if (n == null || Number.isNaN(n)) return "—";
  const currency = opts.currency ?? opts.base ?? "USD";
  const s = withCode(fmt(n, currency, 2), currency, opts.base ?? currency);
  if (n < 0 && Math.abs(n) >= 0.005) return MINUS + s;
  return (opts.sign === "always" && n > 0 ? "+" : "") + s;
}

/** Whole units for headline figures; compact at ≥10M. */
export function moneyWhole(n: number | null | undefined, opts: { currency?: string; sign?: "auto" | "always" } = {}) {
  if (n == null || Number.isNaN(n)) return "—";
  const c = opts.currency ?? "USD";
  const abs = Math.abs(n) >= 10_000_000
    ? new Intl.NumberFormat(LOCALE, { style: "currency", currency: c, currencyDisplay: "narrowSymbol", notation: "compact", maximumSignificantDigits: 3 }).format(Math.abs(n))
    : fmt(n, c, 0);
  if (Math.round(n) < 0) return MINUS + abs;
  return (opts.sign === "always" && Math.round(n) > 0 ? "+" : "") + abs;
}

/** Axis ticks: full below 10,000 on the axis, compact above. */
export function moneyAxis(n: number, axisMax: number, currency = "USD") {
  const abs = Math.abs(axisMax) >= 10_000
    ? new Intl.NumberFormat(LOCALE, { style: "currency", currency, currencyDisplay: "narrowSymbol", notation: "compact", minimumFractionDigits: 0, maximumFractionDigits: 1 }).format(Math.abs(n))
    : fmt(n, currency, 0);
  return n < 0 ? MINUS + abs : abs;
}

export function percent(p: number | null | undefined, opts: { sign?: boolean; digits?: number } = {}) {
  if (p == null || !Number.isFinite(p)) return "—";
  const d = opts.digits ?? 1;
  if (Math.abs(p) < 0.05 && opts.sign) return (0).toFixed(d) + "%";
  const s = Math.abs(p).toFixed(d) + "%";
  if (p < 0) return MINUS + s;
  return (opts.sign && p > 0 ? "+" : "") + s;
}

export type Tone = "positive" | "negative" | "neutral";
/** Tone of a change given whether "up" is good (net worth) or bad (spending). */
export function toneOf(change: number | null | undefined, upIsGood = true): Tone {
  if (change == null || Math.abs(change) < 0.5) return "neutral";
  return (change > 0) === upIsGood ? "positive" : "negative";
}

// ---- dates (transaction dates are calendar dates, never shifted by timezone) ----
const asUTC = (iso: string) => new Date(iso.slice(0, 10) + "T00:00:00Z");

export function plainDate(iso: string | null | undefined, opts: { today?: string; long?: boolean } = {}) {
  if (!iso) return "—";
  const d = asUTC(iso);
  const sameYear = opts.today ? iso.slice(0, 4) === opts.today.slice(0, 4) : true;
  return new Intl.DateTimeFormat(LOCALE, {
    timeZone: "UTC", month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }),
    ...(opts.long ? { weekday: "long", month: "long" } : {}),
  }).format(d);
}

export function longDate(iso: string) {
  return new Intl.DateTimeFormat(LOCALE, { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" }).format(asUTC(iso));
}

export function dayHeader(iso: string, today: string) {
  if (iso === today) return "Today";
  const y = new Date(asUTC(today).getTime() - 86400_000).toISOString().slice(0, 10);
  if (iso === y) return "Yesterday";
  return new Intl.DateTimeFormat(LOCALE, { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(asUTC(iso));
}

export function monthTick(iso: string) {
  const d = asUTC(iso);
  const m = new Intl.DateTimeFormat(LOCALE, { timeZone: "UTC", month: "short" }).format(d);
  return d.getUTCMonth() === 0 ? `${m} ’${String(d.getUTCFullYear()).slice(2)}` : m;
}

/** Instants (sync times): relative under 24h, then absolute. */
export function relativeTime(t: Date | string | null | undefined, now = Date.now()) {
  if (!t) return "never";
  const d = typeof t === "string" ? new Date(t) : t;
  const s = Math.round((now - d.getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Intl.DateTimeFormat(LOCALE, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(d).replace(",", " at");
}

export function mask(m: string | null | undefined) {
  return m ? `••${m}` : "";
}

export function initials(name: string | null | undefined) {
  const w = (name ?? "?").replace(/[^\p{L}\p{N} ]/gu, "").split(/\s+/).filter(Boolean);
  return ((w[0]?.[0] ?? "?") + (w[1]?.[0] ?? w[0]?.[1] ?? "")).toUpperCase();
}

/** January 1st (YYYY-MM-DD) of the household-local year containing `now`. */
export function localYearStart(timezone: string, now: Date = new Date()): string {
  const y = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric" }).format(now);
  return `${y}-01-01`;
}
