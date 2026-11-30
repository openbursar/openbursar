// Seeds realistic fake data for local development and screenshots. Never run against a real deployment.
//   POSTGRES_URL=postgres://postgres@localhost:5432/postgres node scripts/seed-demo.mjs
import postgres from "postgres";

const url = process.env.POSTGRES_URL;
if (!url) throw new Error("POSTGRES_URL required");
const u = new URL(url);
const local = ["localhost", "127.0.0.1"].includes(u.hostname);
if (!local && process.env.SEED_FORCE !== "1") throw new Error("Refusing to seed a non-local database (set SEED_FORCE=1 to override).");
const sql = postgres(u.toString(), { ssl: local ? false : "require", max: 1, onnotice: () => {}, transform: { undefined: null } });

let seed = 42;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const pick = (a) => a[Math.floor(rand() * a.length)];
const iso = (d) => d.toISOString().slice(0, 10);
const DAYS = 400;
const day = (n) => iso(new Date(Date.now() - n * 86400_000));

await sql`delete from fin.items where plaid_item_id like 'demo-%'`;
await sql`delete from fin.securities where id like 'demo-%'`;

const [bank] = await sql`insert into fin.items (plaid_item_id, institution_name, access_token_enc, last_synced_at)
  values ('demo-bank', 'Northwind Bank', 'demo', now()) returning id`;
const [card] = await sql`insert into fin.items (plaid_item_id, institution_name, access_token_enc, last_synced_at)
  values ('demo-card', 'Contoso Card', 'demo', now()) returning id`;
const [brk] = await sql`insert into fin.items (plaid_item_id, institution_name, access_token_enc, last_synced_at)
  values ('demo-brokerage', 'Fabrikam Investing', 'demo', now()) returning id`;

const accounts = [
  { id: "demo-chk", item_id: bank.id, name: "Everyday Checking", mask: "4821", type: "depository", subtype: "checking", currency: "USD" },
  { id: "demo-sav", item_id: bank.id, name: "High-Yield Savings", mask: "9930", type: "depository", subtype: "savings", currency: "USD" },
  { id: "demo-cc", item_id: card.id, name: "Rewards Visa", mask: "1107", type: "credit", subtype: "credit card", currency: "USD" },
  { id: "demo-brk", item_id: brk.id, name: "Individual Brokerage", mask: "5521", type: "investment", subtype: "brokerage", currency: "USD" },
  { id: "demo-ira", item_id: brk.id, name: "Roth IRA", mask: "7740", type: "investment", subtype: "roth", currency: "USD" },
];
await sql`insert into fin.accounts ${sql(accounts)}`;

const merchants = [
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
const recurringBills = [
  ["Netflix", "ENTERTAINMENT", "ENTERTAINMENT_TV_AND_MOVIES", 15.49, 3, "demo-cc"],
  ["Spotify", "ENTERTAINMENT", "ENTERTAINMENT_MUSIC_AND_AUDIO", 11.99, 9, "demo-cc"],
  ["PG&E", "RENT_AND_UTILITIES", "RENT_AND_UTILITIES_GAS_AND_ELECTRICITY", 120, 14, "demo-chk"],
  ["Comcast", "RENT_AND_UTILITIES", "RENT_AND_UTILITIES_INTERNET_AND_CABLE", 80, 18, "demo-chk"],
  ["Equinox", "PERSONAL_CARE", "PERSONAL_CARE_GYMS_AND_FITNESS_CENTERS", 245, 1, "demo-cc"],
  ["Rent - Parkside Apts", "RENT_AND_UTILITIES", "RENT_AND_UTILITIES_RENT", 3200, 1, "demo-chk"],
];

const txs = [];
let n = 0;
const add = (date, amount, merchant, cat, det, acct, pending = false) =>
  txs.push({ id: `demo-tx-${n++}`, account_id: acct, date, amount: Math.round(amount * 100) / 100, currency: "USD",
    name: merchant.toUpperCase(), merchant_name: merchant, category: cat, category_detailed: det, pending,
    payment_channel: "in store" });

for (let d = DAYS; d >= 0; d--) {
  const date = new Date(Date.now() - d * 86400_000);
  const dom = date.getUTCDate();
  for (const [m, cat, det, lo, hi, perMonth] of merchants) {
    if (rand() < perMonth / 30) add(iso(date), -(lo + rand() * (hi - lo)), m, cat, det, rand() < 0.75 ? "demo-cc" : "demo-chk", d < 2 && rand() < 0.5);
  }
  for (const [m, cat, det, amt, bdom, acct] of recurringBills) {
    if (dom === bdom) add(iso(date), -(amt * (cat === "RENT_AND_UTILITIES" && amt < 500 ? 0.8 + rand() * 0.4 : 1)), m, cat, det, acct);
  }
  if (dom === 1 || dom === 15) add(iso(date), 6150, "Acme Corp Payroll", "INCOME", "INCOME_WAGES", "demo-chk");
  if (dom === 22) {
    add(iso(date), -2800, "Rewards Visa Payment", "LOAN_PAYMENTS", "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT", "demo-chk");
    add(iso(date), 2800, "Payment Thank You", "LOAN_PAYMENTS", "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT", "demo-cc");
  }
  if (dom === 2) {
    add(iso(date), -1500, "Transfer to Savings", "TRANSFER_OUT", "TRANSFER_OUT_SAVINGS", "demo-chk");
    add(iso(date), 1500, "Transfer from Checking", "TRANSFER_IN", "TRANSFER_IN_SAVINGS", "demo-sav");
  }
}
for (let i = 0; i < txs.length; i += 1000) await sql`insert into fin.transactions ${sql(txs.slice(i, i + 1000))}`;

// Balance snapshots: walk balances forward with a little drift.
const snaps = [];
let chk = 8200, sav = 24000, cc = 1800;
for (let d = DAYS; d >= 0; d--) {
  chk += (rand() - 0.47) * 400; sav += 1500 / 30 + sav * 0.045 / 365; cc = Math.max(200, cc + (rand() - 0.5) * 300);
  const date = day(d);
  snaps.push({ account_id: "demo-chk", date, current: Math.round(chk * 100) / 100, available: Math.round(chk * 100) / 100 });
  snaps.push({ account_id: "demo-sav", date, current: Math.round(sav * 100) / 100, available: Math.round(sav * 100) / 100 });
  snaps.push({ account_id: "demo-cc", date, current: Math.round(cc * 100) / 100, credit_limit: 15000 });
}

// Securities and holdings with a random-walk price series.
const secs = [
  ["demo-vti", "VTI", "Vanguard Total Stock Market ETF", "etf", 238, 120, "demo-brk"],
  ["demo-vxus", "VXUS", "Vanguard Total International Stock ETF", "etf", 58, 300, "demo-brk"],
  ["demo-bnd", "BND", "Vanguard Total Bond Market ETF", "etf", 72, 150, "demo-brk"],
  ["demo-aapl", "AAPL", "Apple Inc.", "equity", 190, 40, "demo-brk"],
  ["demo-msft", "MSFT", "Microsoft Corp.", "equity", 410, 18, "demo-brk"],
  ["demo-vt", "VT", "Vanguard Total World Stock ETF", "etf", 105, 260, "demo-ira"],
  ["demo-cash", "CUR:USD", "U.S. Dollar", "cash", 1, 3400, "demo-ira"],
];
await sql`insert into fin.securities ${sql(secs.map(([id, ticker, name, type, price]) => ({ id, ticker, name, type, close_price: price, currency: "USD" })))}`;
const holds = [];
for (const [id, , , type, start, qty, acct] of secs) {
  let p = start * 0.85;
  for (let d = DAYS; d >= 0; d--) {
    if (type !== "cash") p *= 1 + (rand() - 0.47) * 0.02;
    holds.push({ account_id: acct, security_id: id, date: day(d), quantity: qty, price: Math.round(p * 100) / 100,
      value: Math.round(p * qty * 100) / 100, cost_basis: Math.round(start * 0.8 * qty * 100) / 100, currency: "USD" });
  }
}
for (let i = 0; i < holds.length; i += 1000) await sql`insert into fin.holding_snapshots ${sql(holds.slice(i, i + 1000))}`;
for (let i = 0; i < snaps.length; i += 1000) await sql`insert into fin.balance_snapshots ${sql(snaps.slice(i, i + 1000))}`;
// Investment account balances from holdings.
const invSnaps = await sql`select account_id, date, sum(value) as v from fin.holding_snapshots where account_id like 'demo-%' group by 1, 2`;
await sql`insert into fin.balance_snapshots ${sql(invSnaps.map((r) => ({ account_id: r.account_id, date: r.date, current: r.v })))}`;
await sql`
  update fin.accounts a set current_balance = s.current, available_balance = s.available, credit_limit = s.credit_limit,
    balance_updated_at = now()
  from (select distinct on (account_id) * from fin.balance_snapshots order by account_id, date desc) s
  where s.account_id = a.id`;

const inv = [];
for (let m = 12; m >= 0; m--) {
  const d = new Date(); d.setUTCMonth(d.getUTCMonth() - m); d.setUTCDate(5);
  inv.push({ id: `demo-inv-c-${m}`, account_id: "demo-ira", security_id: null, date: iso(d), name: "Contribution", type: "cash", subtype: "contribution", quantity: 0, price: 0, amount: 583.33, currency: "USD" });
  inv.push({ id: `demo-inv-b-${m}`, account_id: "demo-ira", security_id: "demo-vt", date: iso(d), name: "BUY VT", type: "buy", subtype: "buy", quantity: 5, price: 105, amount: -525, currency: "USD" });
  if (m % 3 === 0) inv.push({ id: `demo-inv-d-${m}`, account_id: "demo-brk", security_id: "demo-vti", date: iso(d), name: "VTI DIVIDEND", type: "cash", subtype: "dividend", quantity: 0, price: 0, amount: 112.4, currency: "USD" });
}
await sql`insert into fin.investment_transactions ${sql(inv)}`;

const next = (dom) => { const d = new Date(); if (d.getUTCDate() >= dom) d.setUTCMonth(d.getUTCMonth() + 1); d.setUTCDate(dom); return iso(d); };
await sql`insert into fin.recurring_streams ${sql(recurringBills.map(([m, cat, , amt, dom, acct], i) => ({
  id: `demo-rec-${i}`, item_id: acct === "demo-cc" ? card.id : bank.id, account_id: acct, direction: "outflow",
  description: m.toUpperCase(), merchant_name: m, category: cat, frequency: "MONTHLY", average_amount: -amt, last_amount: -amt,
  first_date: day(DAYS), last_date: day(30), predicted_next_date: next(dom), is_active: true, status: "MATURE" })))}`;
await sql`insert into fin.recurring_streams ${sql([{ id: "demo-rec-pay", item_id: bank.id, account_id: "demo-chk", direction: "inflow",
  description: "ACME CORP PAYROLL", merchant_name: "Acme Corp Payroll", category: "INCOME", frequency: "SEMI_MONTHLY",
  average_amount: 6150, last_amount: 6150, first_date: day(DAYS), last_date: day(10), predicted_next_date: next(15), is_active: true, status: "MATURE" }])}`;

console.log(`Seeded ${accounts.length} accounts, ${txs.length} transactions, ${snaps.length + invSnaps.length} balance snapshots, ${holds.length} holding snapshots.`);
await sql.end();
