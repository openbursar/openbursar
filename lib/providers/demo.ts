// Demo provider: realistic, deterministic fake data. Lets people try the dashboard and Claude before
// they have any provider keys, and serves as the reference provider implementation and test fixture.
import { randomBytes } from "node:crypto";
import type { AccountIn, HoldingIn, InvTxIn, Provider, RecurringIn, SecurityIn, SyncBatch, TxIn } from "./types";

type Cursor = { epoch: string; last: string } | null;
const HISTORY_DAYS = 400;

// --- deterministic per-day randomness (so any day can be regenerated identically) ---
function mulberry32(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const dayRng = (date: string, salt: number) => mulberry32(Number(date.replaceAll("-", "")) * 31 + salt);
const addDays = (iso: string, n: number) => new Date(new Date(iso + "T00:00:00Z").getTime() + n * 86400_000).toISOString().slice(0, 10);
const r2 = (n: number) => Math.round(n * 100) / 100;

const ACCOUNTS: AccountIn[] = [
  { externalId: "chk", name: "Everyday Checking", mask: "4821", type: "depository", subtype: "checking", currency: "USD" },
  { externalId: "sav", name: "High-Yield Savings", mask: "9930", type: "depository", subtype: "savings", currency: "USD" },
  { externalId: "cc", name: "Rewards Visa", mask: "1107", type: "credit", subtype: "credit card", currency: "USD" },
  { externalId: "brk", name: "Individual Brokerage", mask: "5521", type: "investment", subtype: "brokerage", currency: "USD" },
  { externalId: "ira", name: "Roth IRA", mask: "7740", type: "investment", subtype: "roth", currency: "USD" },
];

// [merchant, category, detailed, min, max, times per month]
const SPEND: [string, string, string, number, number, number][] = [
  ["Whole Foods", "FOOD_AND_DRINK", "FOOD_AND_DRINK_GROCERIES", 40, 160, 6],
  ["Trader Joe's", "FOOD_AND_DRINK", "FOOD_AND_DRINK_GROCERIES", 25, 90, 4],
  ["Blue Bottle Coffee", "FOOD_AND_DRINK", "FOOD_AND_DRINK_COFFEE", 5, 9, 10],
  ["Sweetgreen", "FOOD_AND_DRINK", "FOOD_AND_DRINK_RESTAURANT", 13, 19, 5],
  ["Nopa", "FOOD_AND_DRINK", "FOOD_AND_DRINK_RESTAURANT", 60, 180, 2],
  ["Uber", "TRANSPORTATION", "TRANSPORTATION_TAXIS_AND_RIDE_SHARES", 12, 45, 4],
  ["Shell", "TRANSPORTATION", "TRANSPORTATION_GAS", 35, 70, 3],
  ["Amazon", "GENERAL_MERCHANDISE", "GENERAL_MERCHANDISE_ONLINE_MARKETPLACES", 10, 220, 6],
  ["Target", "GENERAL_MERCHANDISE", "GENERAL_MERCHANDISE_SUPERSTORES", 20, 140, 2],
  ["REI", "GENERAL_MERCHANDISE", "GENERAL_MERCHANDISE_SPORTING_GOODS", 40, 300, 0.5],
  ["Delta Air Lines", "TRAVEL", "TRAVEL_FLIGHTS", 220, 640, 0.3],
  ["Airbnb", "TRAVEL", "TRAVEL_LODGING", 300, 900, 0.2],
  ["CVS Pharmacy", "MEDICAL", "MEDICAL_PHARMACIES_AND_SUPPLEMENTS", 8, 60, 1],
  ["AMC Theatres", "ENTERTAINMENT", "ENTERTAINMENT_TV_AND_MOVIES", 15, 40, 1],
];
// [merchant, category, detailed, amount, day of month, account]
const BILLS: [string, string, string, number, number, string][] = [
  ["Netflix", "ENTERTAINMENT", "ENTERTAINMENT_TV_AND_MOVIES", 15.49, 3, "cc"],
  ["Spotify", "ENTERTAINMENT", "ENTERTAINMENT_MUSIC_AND_AUDIO", 11.99, 9, "cc"],
  ["PG&E", "RENT_AND_UTILITIES", "RENT_AND_UTILITIES_GAS_AND_ELECTRICITY", 120, 14, "chk"],
  ["Comcast", "RENT_AND_UTILITIES", "RENT_AND_UTILITIES_INTERNET_AND_CABLE", 80, 18, "chk"],
  ["Equinox", "PERSONAL_CARE", "PERSONAL_CARE_GYMS_AND_FITNESS_CENTERS", 245, 1, "cc"],
  ["Parkside Apartments", "RENT_AND_UTILITIES", "RENT_AND_UTILITIES_RENT", 3200, 1, "chk"],
];
// [id, ticker, name, type, start price, quantity, account]
const SECURITIES: [string, string, string, string, number, number, string][] = [
  ["vti", "VTI", "Vanguard Total Stock Market ETF", "etf", 238, 120, "brk"],
  ["vxus", "VXUS", "Vanguard Total International Stock ETF", "etf", 58, 300, "brk"],
  ["bnd", "BND", "Vanguard Total Bond Market ETF", "etf", 72, 150, "brk"],
  ["aapl", "AAPL", "Apple Inc.", "equity", 190, 40, "brk"],
  ["msft", "MSFT", "Microsoft Corp.", "equity", 410, 18, "brk"],
  ["vt", "VT", "Vanguard Total World Stock ETF", "etf", 105, 260, "ira"],
  ["cash", "CUR:USD", "U.S. Dollar", "cash", 1, 3400, "ira"],
];

function transactionsFor(date: string): TxIn[] {
  const rnd = dayRng(date, 1);
  const dom = Number(date.slice(8, 10));
  const out: TxIn[] = [];
  let n = 0;
  const add = (amount: number, merchant: string, category: string, detailed: string, account: string, isTransfer = false) =>
    out.push({
      externalId: `${date}-${n++}`, accountExternalId: account, date, amount: r2(amount), currency: "USD",
      description: merchant.toUpperCase(), merchant, category, categoryDetailed: detailed, isTransfer, paymentChannel: "in store",
    });
  for (const [m, c, d, lo, hi, perMonth] of SPEND) {
    if (rnd() < perMonth / 30) add(-(lo + rnd() * (hi - lo)), m, c, d, rnd() < 0.75 ? "cc" : "chk");
  }
  for (const [m, c, d, amt, bdom, acct] of BILLS) {
    if (dom === bdom) add(-(amt < 500 && c === "RENT_AND_UTILITIES" ? amt * (0.8 + rnd() * 0.4) : amt), m, c, d, acct);
  }
  if (dom === 1 || dom === 15) add(6150, "Acme Corp Payroll", "INCOME", "INCOME_WAGES", "chk");
  if (dom === 22) {
    add(-2800, "Rewards Visa Payment", "LOAN_PAYMENTS", "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT", "chk", true);
    add(2800, "Payment Thank You", "LOAN_PAYMENTS", "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT", "cc", true);
  }
  if (dom === 2) {
    add(-1500, "Transfer to Savings", "TRANSFER_OUT", "TRANSFER_OUT_SAVINGS", "chk", true);
    add(1500, "Transfer from Checking", "TRANSFER_IN", "TRANSFER_IN_SAVINGS", "sav", true);
  }
  return out;
}

/** Walk balances and prices forward from the epoch; returns per-day series. */
function simulate(epoch: string, today: string) {
  const balances: { date: string; chk: number; sav: number; cc: number }[] = [];
  const prices: Record<string, number> = Object.fromEntries(SECURITIES.map(([id, , , type, p]) => [id, type === "cash" ? p : p * 0.85]));
  const priceSeries: { date: string; prices: Record<string, number> }[] = [];
  let chk = 8200, sav = 24000, cc = 1800;
  for (let d = epoch; d <= today; d = addDays(d, 1)) {
    const rnd = dayRng(d, 2);
    chk += (rnd() - 0.47) * 400;
    sav += 1500 / 30 + (sav * 0.045) / 365;
    cc = Math.max(200, cc + (rnd() - 0.5) * 300);
    balances.push({ date: d, chk: r2(chk), sav: r2(sav), cc: r2(cc) });
    for (const [id, , , type] of SECURITIES) if (type !== "cash") prices[id] *= 1 + (rnd() - 0.47) * 0.02;
    priceSeries.push({ date: d, prices: { ...prices } });
  }
  return { balances, priceSeries };
}

const holdingsAt = (prices: Record<string, number>): HoldingIn[] =>
  SECURITIES.map(([id, , , , start, qty, acct]) => ({
    accountExternalId: acct, securityExternalId: id, quantity: qty, price: r2(prices[id]),
    value: r2(prices[id] * qty), costBasis: r2(start * (start === 1 ? 1 : 0.8) * qty), currency: "USD",
  }));

function nextOn(today: string, dom: number) {
  const d = new Date(today + "T00:00:00Z");
  if (d.getUTCDate() >= dom) d.setUTCMonth(d.getUTCMonth() + 1);
  d.setUTCDate(dom);
  return d.toISOString().slice(0, 10);
}

export const demoProvider: Provider<Record<string, never>> = {
  id: "demo",
  name: "Demo data",
  description: "A fictional household with 13 months of history. Try everything without connecting a bank.",
  capabilities: { transactions: true, holdings: true, webhooks: false, historyDays: HISTORY_DAYS },
  connect: { kind: "none" },

  async complete() {
    return { externalId: `demo-${randomBytes(4).toString("hex")}`, institution: "Demo Bank & Brokerage" };
  },

  async sync(ctx, conn) {
    const cur = conn.cursor as Cursor;
    const epoch = cur?.epoch ?? addDays(ctx.today, -HISTORY_DAYS);
    const { balances, priceSeries } = simulate(epoch, ctx.today);
    const latest = balances[balances.length - 1];
    const latestPrices = priceSeries[priceSeries.length - 1].prices;
    const holdings = holdingsAt(latestPrices);
    const inv = (acct: string) => r2(holdings.filter((h) => h.accountExternalId === acct).reduce((t, h) => t + (h.value ?? 0), 0));

    const accounts = ACCOUNTS.map((a) => {
      const cur = { chk: latest.chk, sav: latest.sav, cc: latest.cc, brk: inv("brk"), ira: inv("ira") }[a.externalId]!;
      return { ...a, current: cur, available: a.type === "depository" ? cur : null, limit: a.type === "credit" ? 15000 : null };
    });

    // Transactions: full history on first sync, then the last few days (idempotent upserts).
    const from = cur ? addDays(cur.last, -3) : epoch;
    const txs: TxIn[] = [];
    for (let d = from; d <= ctx.today; d = addDays(d, 1)) txs.push(...transactionsFor(d));

    const securities: SecurityIn[] = SECURITIES.map(([id, ticker, name, type]) => ({
      externalId: id, ticker, name, type, closePrice: r2(latestPrices[id]), closePriceAsOf: ctx.today, currency: "USD",
    }));

    const batch: SyncBatch = { accounts, transactions: { upsert: txs }, securities, holdings, cursor: { epoch, last: ctx.today }, status: "ok" };

    if (!cur) {
      batch.balanceHistory = balances.flatMap((b, i) => {
        const p = priceSeries[i].prices;
        const h = holdingsAt(p);
        const sum = (acct: string) => r2(h.filter((x) => x.accountExternalId === acct).reduce((t, x) => t + (x.value ?? 0), 0));
        return [
          { accountExternalId: "chk", date: b.date, current: b.chk, available: b.chk },
          { accountExternalId: "sav", date: b.date, current: b.sav, available: b.sav },
          { accountExternalId: "cc", date: b.date, current: b.cc },
          { accountExternalId: "brk", date: b.date, current: sum("brk") },
          { accountExternalId: "ira", date: b.date, current: sum("ira") },
        ];
      });
      batch.holdingHistory = priceSeries.flatMap(({ date, prices }) => holdingsAt(prices).map((h) => ({ ...h, date })));
      const invTx: InvTxIn[] = [];
      const base = new Date(ctx.today + "T00:00:00Z");
      for (let m = 15; m >= 0; m--) {
        const date = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() - m, 5)).toISOString().slice(0, 10);
        if (date > ctx.today) continue;
        invTx.push({ externalId: `c-${date}`, accountExternalId: "ira", date, description: "Contribution", type: "cash", subtype: "contribution", amount: 583.33, currency: "USD" });
        invTx.push({ externalId: `b-${date}`, accountExternalId: "ira", securityExternalId: "vt", date, description: "BUY VT", type: "buy", subtype: "buy", quantity: 5, price: 105, amount: -525, currency: "USD" });
        if (m % 3 === 0) invTx.push({ externalId: `d-${date}`, accountExternalId: "brk", securityExternalId: "vti", date, description: "VTI DIVIDEND", type: "cash", subtype: "dividend", amount: 112.4, currency: "USD" });
      }
      batch.investmentTransactions = invTx;
    }

    const recurringDoms = new Set([1, 15, ...BILLS.map((b) => b[4])]);
    const stats = new Map<string, { firstDate: string; lastDate: string; sum: number; count: number; lastAmount: number }>();
    for (let d = epoch; d <= ctx.today; d = addDays(d, 1)) {
      if (!recurringDoms.has(Number(d.slice(8, 10)))) continue;
      for (const tx of transactionsFor(d)) {
        if (!tx.merchant) continue;
        const s = stats.get(tx.merchant);
        if (!s) stats.set(tx.merchant, { firstDate: d, lastDate: d, sum: tx.amount, count: 1, lastAmount: tx.amount });
        else { s.lastDate = d; s.sum += tx.amount; s.count++; s.lastAmount = tx.amount; }
      }
    }

    const recurring: RecurringIn[] = BILLS.map(([m, c, , amt, dom, acct]) => {
      const s = stats.get(m);
      return {
        externalId: `bill-${m}`, accountExternalId: acct, direction: "outflow", description: m.toUpperCase(), merchant: m, category: c,
        frequency: "MONTHLY", averageAmount: s ? r2(s.sum / s.count) : -amt, lastAmount: s ? s.lastAmount : -amt,
        firstDate: s?.firstDate ?? epoch, lastDate: s?.lastDate ?? addDays(nextOn(ctx.today, dom), -30),
        predictedNextDate: nextOn(ctx.today, dom), isActive: true, status: "MATURE",
      };
    });
    const pay = stats.get("Acme Corp Payroll");
    recurring.push({
      externalId: "payroll", accountExternalId: "chk", direction: "inflow", description: "ACME CORP PAYROLL", merchant: "Acme Corp Payroll",
      category: "INCOME", frequency: "SEMI_MONTHLY", averageAmount: pay ? r2(pay.sum / pay.count) : 6150, lastAmount: pay ? pay.lastAmount : 6150,
      firstDate: pay?.firstDate ?? epoch, lastDate: pay?.lastDate ?? addDays(ctx.today, -10),
      predictedNextDate: nextOn(ctx.today, Number(ctx.today.slice(8)) < 15 ? 15 : 1), isActive: true, status: "MATURE",
    });
    batch.recurring = recurring;
    return batch;
  },
};
