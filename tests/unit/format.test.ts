// Formatting rules from docs/ui-design.md §3.
// The calendar-date tests must hold in a timezone west of UTC; set it before any Date is used.
process.env.TZ = "America/Los_Angeles";

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  dayHeader, initials, longDate, mask, money, moneyAxis, moneyParts, moneyWhole, monthTick, percent, plainDate, relativeTime, toneOf,
} from "../../lib/format";

const M = "−"; // U+2212 MINUS SIGN

describe("money", () => {
  test("uses U+2212 for negatives, never a hyphen, and the sign precedes the symbol", () => {
    assert.equal(money(-42.18), `${M}$42.18`);
    assert.equal(money(-1912.85), `${M}$1,912.85`);
    assert.ok(!money(-5).includes("-"));
    assert.ok(!money(-5).includes("$" + M));
  });
  test("positives are unsigned by default and +signed with sign: always", () => {
    assert.equal(money(3120), "$3,120.00");
    assert.equal(money(3120, { sign: "always" }), "+$3,120.00");
  });
  test("zero and sub-cent negatives get no sign (no minus zero)", () => {
    assert.equal(money(0), "$0.00");
    assert.equal(money(0, { sign: "always" }), "$0.00");
    assert.equal(money(-0.004), "$0.00");
    assert.equal(money(-0.004, { sign: "always" }), "$0.00");
    assert.equal(money(-0.005), `${M}$0.01`);
  });
  test("null, undefined and NaN render an em dash", () => {
    assert.equal(money(null), "—");
    assert.equal(money(undefined), "—");
    assert.equal(money(Number.NaN), "—");
  });
  test("always 2 decimals and thousands separators", () => {
    assert.equal(money(1204), "$1,204.00");
    assert.equal(money(1234567.891), "$1,234,567.89");
  });
  test("a foreign currency shows the ISO code, not a symbol", () => {
    assert.equal(money(1204, { currency: "EUR", base: "USD" }), "1,204.00 EUR");
    assert.equal(money(-1204, { currency: "EUR", base: "USD" }), `${M}1,204.00 EUR`);
    assert.equal(money(50, { currency: "GBP", base: "USD", sign: "always" }), "+50.00 GBP");
  });
  test("the base currency shows the symbol only, even when it is not USD", () => {
    assert.equal(money(1204, { currency: "EUR", base: "EUR" }), "€1,204.00");
    assert.equal(money(1204, { currency: "USD", base: "USD" }), "$1,204.00");
  });
  test("with no base given, the amount's own currency is treated as the base", () => {
    assert.equal(money(10, { currency: "EUR" }), "€10.00");
  });
  test("matches previous money() implementation byte-for-byte across all inputs", () => {
    const oldFmt = (n: number, currency: string, digits: number) =>
      new Intl.NumberFormat("en-US", {
        style: "currency", currency, currencyDisplay: "narrowSymbol", minimumFractionDigits: digits, maximumFractionDigits: digits,
      }).format(Math.abs(n));
    const oldWithCode = (abs: string, currency: string, base: string) =>
      currency === base ? abs : `${abs.replace(/[^\d.,]/g, "")} ${currency}`;
    const oldMoney = (n: number | null | undefined, opts: { currency?: string | null; base?: string; sign?: "auto" | "always" } = {}) => {
      if (n == null || Number.isNaN(n)) return "—";
      const currency = opts.currency ?? opts.base ?? "USD";
      const s = oldWithCode(oldFmt(n, currency, 2), currency, opts.base ?? currency);
      if (n < 0 && Math.abs(n) >= 0.005) return M + s;
      return (opts.sign === "always" && n > 0 ? "+" : "") + s;
    };

    const cases: Array<[number | null | undefined, { currency?: string | null; base?: string; sign?: "auto" | "always" }]> = [
      [1234.56, {}],
      [-1234.56, {}],
      [0, {}],
      [-0, {}],
      [0, { sign: "always" }],
      [-0, { sign: "always" }],
      [null, {}],
      [undefined, {}],
      [Number.NaN, {}],
      [9876543210.12, {}],
      [-9876543210.12, { sign: "always" }],
      [1.005, {}],
      [-1.005, {}],
      [0.125, {}],
      [-0.004, {}],
      [0.004, { sign: "always" }],
      [42, { sign: "always" }],
      [42, { sign: "auto" }],
      [-42, { sign: "always" }],
      [-42, { sign: "auto" }],
      [1204.5, { currency: "EUR" }],
      [1204.5, { currency: "EUR", base: "USD" }],
      [-1204.5, { currency: "EUR", base: "USD", sign: "always" }],
      [1204.5, { currency: "EUR", base: "EUR" }],
      [50, { currency: "GBP", base: "USD", sign: "always" }],
      [50, { currency: "GBP", base: "GBP" }],
      [1204, { currency: "JPY" }],
      [-1204, { currency: "JPY", base: "USD", sign: "auto" }],
      [1204, { currency: "KRW" }],
      [-1204, { currency: "KRW", base: "USD", sign: "always" }],
      [100, { currency: null, base: "EUR" }],
    ];
    for (const [n, opts] of cases) {
      assert.equal(money(n, opts), oldMoney(n, opts), `mismatch for n=${String(n)} opts=${JSON.stringify(opts)}`);
    }
  });
});

describe("moneyParts", () => {
  const join = (p: ReturnType<typeof moneyParts>) => p.sign + p.whole + p.cents + (p.code ? ` ${p.code}` : "");
  test("splits USD positive, negative, sign: always, and zero", () => {
    assert.deepEqual(moneyParts(1234.42), { sign: "", whole: "$1,234", cents: ".42", code: "" });
    assert.deepEqual(moneyParts(-42.18), { sign: M, whole: "$42", cents: ".18", code: "" });
    assert.deepEqual(moneyParts(3120, { sign: "always" }), { sign: "+", whole: "$3,120", cents: ".00", code: "" });
    assert.deepEqual(moneyParts(0), { sign: "", whole: "$0", cents: ".00", code: "" });
    assert.deepEqual(moneyParts(0, { sign: "always" }), { sign: "", whole: "$0", cents: ".00", code: "" });
  });
  test("zero-decimal currencies (JPY, KRW) have empty cents", () => {
    assert.deepEqual(moneyParts(1204, { currency: "JPY" }), { sign: "", whole: "¥1,204", cents: "", code: "" });
    assert.deepEqual(moneyParts(1204, { currency: "KRW" }), { sign: "", whole: "₩1,204", cents: "", code: "" });
  });
  test("non-base currency sets code and omits symbol", () => {
    assert.deepEqual(moneyParts(-1204.5, { currency: "EUR", base: "USD" }), { sign: M, whole: "1,204", cents: ".50", code: "EUR" });
    assert.equal(join(moneyParts(-1204.5, { currency: "EUR", base: "USD" })), money(-1204.5, { currency: "EUR", base: "USD" }));
  });
  test("null returns em dash in whole and empty parts", () => {
    assert.deepEqual(moneyParts(null), { sign: "", whole: "—", cents: "", code: "" });
    assert.equal(join(moneyParts(null)), money(null));
  });
  test("joining parts equals money() across cases", () => {
    for (const [n, opts] of [
      [1234.42, {}],
      [-1912.85, {}],
      [50, { sign: "always" as const }],
      [0, { sign: "always" as const }],
      [50, { currency: "GBP", base: "USD", sign: "always" as const }],
      [null, {}],
    ] as const) {
      assert.equal(join(moneyParts(n, opts)), money(n, opts));
    }
  });
});

describe("moneyWhole", () => {
  test("whole units, signed like money", () => {
    assert.equal(moneyWhole(284913.4), "$284,913");
    assert.equal(moneyWhole(-447), `${M}$447`);
    assert.equal(moneyWhole(3412, { sign: "always" }), "+$3,412");
  });
  test("values that round to zero carry no sign", () => {
    assert.equal(moneyWhole(-0.4), "$0");
    assert.equal(moneyWhole(0.4, { sign: "always" }), "$0");
  });
  test("compact at 10 million and up, with 3 significant digits", () => {
    assert.equal(moneyWhole(12_400_000), "$12.4M");
    assert.equal(moneyWhole(-12_400_000), `${M}$12.4M`);
    assert.equal(moneyWhole(9_999_999), "$9,999,999");
  });
  test("null renders an em dash", () => {
    assert.equal(moneyWhole(null), "—");
  });
});

describe("moneyAxis", () => {
  test("full below 10,000 on the axis, compact above", () => {
    assert.equal(moneyAxis(2000, 5000), "$2,000");
    assert.equal(moneyAxis(250_000, 1_000_000), "$250K");
    assert.equal(moneyAxis(1_500_000, 2_000_000), "$1.5M");
    assert.equal(moneyAxis(2000, 10_000), "$2K");
  });
  test("negative ticks use U+2212", () => {
    assert.equal(moneyAxis(-2000, 5000), `${M}$2,000`);
    assert.equal(moneyAxis(-250_000, 1_000_000), `${M}$250K`);
  });
});

describe("percent", () => {
  test("one decimal by default, unsigned unless asked", () => {
    assert.equal(percent(46.2), "46.2%");
    assert.equal(percent(1.234, { sign: true }), "+1.2%");
    assert.equal(percent(1.234, { digits: 0 }), "1%");
  });
  test("negatives use U+2212", () => {
    assert.equal(percent(-0.4, { sign: true }), `${M}0.4%`);
    assert.equal(percent(-12.5), `${M}12.5%`);
  });
  test("magnitudes under 0.05 show 0.0% when signed", () => {
    assert.equal(percent(0.04, { sign: true }), "0.0%");
    assert.equal(percent(-0.04, { sign: true }), "0.0%");
    assert.equal(percent(0, { sign: true }), "0.0%");
  });
  test("null, NaN and infinities render an em dash, never ∞% or NaN%", () => {
    for (const v of [null, undefined, Number.NaN, Infinity, -Infinity]) assert.equal(percent(v), "—");
  });
});

describe("toneOf", () => {
  test("up is good by default; the flag flips it (spending)", () => {
    assert.equal(toneOf(100), "positive");
    assert.equal(toneOf(-100), "negative");
    assert.equal(toneOf(100, false), "negative");
    assert.equal(toneOf(-100, false), "positive");
  });
  test("under $0.50 or missing is neutral", () => {
    assert.equal(toneOf(0.49), "neutral");
    assert.equal(toneOf(-0.49), "neutral");
    assert.equal(toneOf(null), "neutral");
  });
});

describe("calendar dates", () => {
  test("the test process really is west of UTC", () => {
    assert.ok(new Date(2026, 10, 18).getTimezoneOffset() > 0);
  });
  test("plainDate never shifts the day", () => {
    assert.equal(plainDate("2026-11-18"), "Nov 18");
    assert.equal(plainDate("2026-01-01"), "Jan 1");
    assert.equal(plainDate("2026-12-31"), "Dec 31");
    assert.equal(plainDate("2026-03-08"), "Mar 8"); // US DST start
    assert.equal(plainDate("2026-11-01"), "Nov 1"); // US DST end
  });
  test("plainDate accepts a timestamp prefix and ignores the time part", () => {
    assert.equal(plainDate("2026-11-18T00:00:00.000Z"), "Nov 18");
    assert.equal(plainDate("2026-11-18T23:59:59-08:00"), "Nov 18");
  });
  test("plainDate shows the year only when it differs from today's", () => {
    assert.equal(plainDate("2026-11-18", { today: "2026-11-30" }), "Nov 18");
    assert.equal(plainDate("2025-11-18", { today: "2026-11-30" }), "Nov 18, 2025");
  });
  test("plainDate long form", () => {
    assert.equal(plainDate("2026-11-18", { long: true }), "Wednesday, November 18");
  });
  test("plainDate of nothing is an em dash", () => {
    assert.equal(plainDate(null), "—");
    assert.equal(plainDate(undefined), "—");
    assert.equal(plainDate(""), "—");
  });
  test("longDate", () => {
    assert.equal(longDate("2026-11-18"), "Wednesday, November 18");
  });
  test("dayHeader: Today, Yesterday, then weekday + date", () => {
    assert.equal(dayHeader("2026-11-30", "2026-11-30"), "Today");
    assert.equal(dayHeader("2026-11-29", "2026-11-30"), "Yesterday");
    assert.equal(dayHeader("2026-11-16", "2026-11-30"), "Mon, Nov 16");
  });
  test("dayHeader: Yesterday across a month and year boundary", () => {
    assert.equal(dayHeader("2025-12-31", "2026-01-01"), "Yesterday");
    assert.equal(dayHeader("2026-02-28", "2026-03-01"), "Yesterday");
    assert.equal(dayHeader("2024-02-29", "2024-03-01"), "Yesterday"); // leap day
  });
  test("monthTick adds the year on January only", () => {
    assert.equal(monthTick("2026-03-01"), "Mar");
    assert.equal(monthTick("2026-01-01"), "Jan ’26");
    assert.equal(monthTick("2026-12-01"), "Dec");
  });
  test("results are identical in UTC and in Los Angeles (child processes)", () => {
    const script = `
      import { plainDate, longDate, dayHeader, monthTick } from "./lib/format.ts";
      console.log(JSON.stringify([plainDate("2026-11-18"), longDate("2026-03-08"), dayHeader("2026-11-29", "2026-11-30"), monthTick("2026-01-01")]));`;
    const run = (tz: string) =>
      execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], { env: { ...process.env, TZ: tz }, encoding: "utf8" });
    const outs = ["UTC", "America/Los_Angeles", "Pacific/Auckland", "Pacific/Kiritimati"].map(run);
    for (const o of outs) assert.equal(o, outs[0]);
    assert.deepEqual(JSON.parse(outs[0]), ["Nov 18", "Sunday, March 8", "Yesterday", "Jan ’26"]);
  });
});

describe("relativeTime", () => {
  const now = Date.UTC(2026, 10, 30, 12, 0, 0);
  const ago = (s: number) => new Date(now - s * 1000);
  test("never", () => {
    assert.equal(relativeTime(null), "never");
    assert.equal(relativeTime(undefined), "never");
  });
  test("just now under a minute", () => {
    assert.equal(relativeTime(ago(0), now), "just now");
    assert.equal(relativeTime(ago(59), now), "just now");
  });
  test("minutes and hours", () => {
    assert.equal(relativeTime(ago(60), now), "1 min ago");
    assert.equal(relativeTime(ago(12 * 60), now), "12 min ago");
    assert.equal(relativeTime(ago(3599), now), "60 min ago"); // rounds; documents current behaviour
    assert.equal(relativeTime(ago(3600), now), "1 h ago");
    assert.equal(relativeTime(ago(3 * 3600), now), "3 h ago");
  });
  test("accepts an ISO string", () => {
    assert.equal(relativeTime(ago(7200).toISOString(), now), "2 h ago");
  });
  test("24 hours and older switch to an absolute date with ' at '", () => {
    const t = new Date(2026, 10, 14, 9, 2); // local time
    assert.equal(relativeTime(t, new Date(2026, 10, 30, 12).getTime()), "Nov 14 at 9:02 AM");
  });
  test("a time in the future is just now (clock skew)", () => {
    assert.equal(relativeTime(new Date(now + 5000), now), "just now");
  });
});

describe("mask and initials", () => {
  test("mask", () => {
    assert.equal(mask("4821"), "••4821");
    assert.equal(mask(null), "");
    assert.equal(mask(""), "");
  });
  test("initials: two words, one word, punctuation, unicode, empty", () => {
    assert.equal(initials("Blue Bottle Coffee"), "BB");
    assert.equal(initials("Whole Foods"), "WF");
    assert.equal(initials("Amazon"), "AM");
    assert.equal(initials("A"), "A");
    assert.equal(initials("trader joe's"), "TJ");
    assert.equal(initials("  --  "), "?");
    assert.equal(initials(""), "?");
    assert.equal(initials(null), "?");
    assert.equal(initials("élan vital"), "ÉV");
    assert.equal(initials("7-Eleven"), "7E");
  });
});
