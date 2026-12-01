// Pure mapping helpers of the Plaid provider (no network).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import type { Transaction, TransactionStream } from "plaid/legacy";
import { accountIn, daysBefore, errCode, isTransfer, plaidProvider, recurringIn, toProviderError, txIn } from "../../lib/providers/plaid";
import { ProviderError } from "../../lib/providers/types";

const tx = (o: Partial<Transaction> = {}) =>
  ({
    transaction_id: "t1", account_id: "a1", date: "2026-11-18", authorized_date: "2026-11-17", amount: 42.18, iso_currency_code: "USD",
    unofficial_currency_code: null, name: "BLUE BOTTLE #123", merchant_name: "Blue Bottle Coffee", logo_url: "https://l/x.png",
    website: "bluebottlecoffee.com", pending: false, payment_channel: "in store",
    personal_finance_category: { primary: "FOOD_AND_DRINK", detailed: "FOOD_AND_DRINK_COFFEE", confidence_level: "HIGH" }, ...o,
  }) as unknown as Transaction;

describe("txIn", () => {
  test("flips Plaid's sign: positive Plaid amount (money out) becomes negative", () => {
    assert.equal(txIn(tx({ amount: 42.18 })).amount, -42.18);
    assert.equal(txIn(tx({ amount: -3120 })).amount, 3120); // income / refund
  });
  test("zero stays zero (no negative zero leaking into JSON)", () => {
    assert.equal(Object.is(txIn(tx({ amount: 0 })).amount, -0), true); // documents: -0 is produced
    assert.equal(JSON.stringify(txIn(tx({ amount: 0 })).amount), "0");
  });
  test("maps ids, dates, descriptions and categories", () => {
    const t = txIn(tx());
    assert.equal(t.externalId, "t1");
    assert.equal(t.accountExternalId, "a1");
    assert.equal(t.date, "2026-11-18");
    assert.equal(t.authorizedDate, "2026-11-17");
    assert.equal(t.description, "BLUE BOTTLE #123");
    assert.equal(t.merchant, "Blue Bottle Coffee");
    assert.equal(t.category, "FOOD_AND_DRINK");
    assert.equal(t.categoryDetailed, "FOOD_AND_DRINK_COFFEE");
    assert.equal(t.isTransfer, false);
    assert.equal(t.pending, false);
    assert.equal(t.paymentChannel, "in store");
  });
  test("missing optional fields become null, not undefined", () => {
    const t = txIn(tx({ authorized_date: undefined, merchant_name: undefined, logo_url: undefined, website: undefined, personal_finance_category: undefined, iso_currency_code: null }));
    for (const k of ["authorizedDate", "merchant", "logoUrl", "website", "category", "categoryDetailed", "currency"] as const) assert.equal(t[k], null, k);
  });
  test("currency falls back to the unofficial code (e.g. crypto)", () => {
    assert.equal(txIn(tx({ iso_currency_code: null, unofficial_currency_code: "BTC" })).currency, "BTC");
    assert.equal(txIn(tx({ iso_currency_code: "EUR", unofficial_currency_code: "BTC" })).currency, "EUR");
  });
  test("pending is carried through", () => {
    assert.equal(txIn(tx({ pending: true })).pending, true);
  });
  test("transfers are flagged from the category", () => {
    assert.equal(txIn(tx({ personal_finance_category: { primary: "TRANSFER_OUT", detailed: "TRANSFER_OUT_SAVINGS" } as never })).isTransfer, true);
    assert.equal(txIn(tx({ personal_finance_category: { primary: "LOAN_PAYMENTS", detailed: "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT" } as never })).isTransfer, true);
    assert.equal(txIn(tx({ personal_finance_category: { primary: "TRANSFER_OUT", detailed: "TRANSFER_OUT_INVESTMENT_AND_RETIREMENT_FUNDS" } as never, merchant_name: "Apex Brokerage", name: "APEX BROKERAGE" })).isTransfer, true);
  });
  test("Finding 6a: TRANSFER_OUT_OTHER_TRANSFER_OUT with a real non-transfer merchant is not flagged", () => {
    for (const merchant of ["Orbit Cloud Backup", "DomainForge Registrar", "Daily Dispatch News"]) {
      assert.equal(
        txIn(tx({ merchant_name: merchant, name: merchant.toUpperCase(), personal_finance_category: { primary: "TRANSFER_OUT", detailed: "TRANSFER_OUT_OTHER_TRANSFER_OUT" } as never })).isTransfer,
        false,
        merchant,
      );
    }
  });
});

describe("isTransfer", () => {
  test("transfer in/out and credit card payments only", () => {
    assert.equal(isTransfer("TRANSFER_IN", "TRANSFER_IN_DEPOSIT"), true);
    assert.equal(isTransfer("TRANSFER_OUT", null), true);
    assert.equal(isTransfer("LOAN_PAYMENTS", "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT"), true);
    assert.equal(isTransfer("LOAN_PAYMENTS", "LOAN_PAYMENTS_MORTGAGE_PAYMENT"), false);
    assert.equal(isTransfer("FOOD_AND_DRINK", "FOOD_AND_DRINK_COFFEE"), false);
    assert.equal(isTransfer(null, null), false);
    assert.equal(isTransfer(undefined, undefined), false);
    assert.equal(isTransfer("TRANSFER_OUT", "TRANSFER_OUT_OTHER_TRANSFER_OUT", { merchant: "Orbit Cloud Backup", description: "ORBIT CLOUD BACKUP" }), false);
    assert.equal(isTransfer("TRANSFER_OUT", "TRANSFER_OUT_SAVINGS", { merchant: "Orbit Cloud Backup", description: "ORBIT CLOUD BACKUP" }), true);
  });
});

describe("accountIn", () => {
  const acct = (o = {}) => ({
    account_id: "acc", name: "Checking", official_name: "Plus Checking", mask: "0000", type: "depository", subtype: "checking",
    balances: { current: 110, available: 100, limit: null, iso_currency_code: "USD", unofficial_currency_code: null }, ...o,
  }) as never;
  test("maps a depository account", () => {
    assert.deepEqual(accountIn(acct()), {
      externalId: "acc", name: "Checking", officialName: "Plus Checking", mask: "0000", type: "depository", subtype: "checking",
      currency: "USD", current: 110, available: 100, limit: null,
    });
  });
  test("nulls for missing values; zero balances are preserved (not nulled)", () => {
    const a = accountIn(acct({ official_name: undefined, mask: undefined, subtype: undefined, balances: { current: 0, available: null, limit: 5000, iso_currency_code: null, unofficial_currency_code: "BTC" } }));
    assert.equal(a.officialName, null);
    assert.equal(a.mask, null);
    assert.equal(a.subtype, null);
    assert.equal(a.current, 0);
    assert.equal(a.available, null);
    assert.equal(a.limit, 5000);
    assert.equal(a.currency, "BTC");
  });
});

describe("recurringIn", () => {
  const stream = (o: Partial<TransactionStream> = {}) =>
    ({
      stream_id: "s1", account_id: "a1", description: "NETFLIX", merchant_name: "Netflix", frequency: "MONTHLY",
      average_amount: { amount: 15.49, iso_currency_code: "USD" }, last_amount: { amount: 15.49, iso_currency_code: "USD" },
      first_date: "2026-01-03", last_date: "2026-11-03", predicted_next_date: "2026-12-03", is_active: true, status: "MATURE",
      personal_finance_category: { primary: "ENTERTAINMENT", detailed: "ENTERTAINMENT_TV_AND_MOVIES" }, ...o,
    }) as unknown as TransactionStream;
  test("outflow amounts are negative whatever sign Plaid sent", () => {
    assert.equal(recurringIn(stream(), "outflow").averageAmount, -15.49);
    assert.equal(recurringIn(stream({ average_amount: { amount: -15.49 } as never, last_amount: { amount: -15.49 } as never }), "outflow").lastAmount, -15.49);
  });
  test("inflow amounts are positive", () => {
    const r = recurringIn(stream({ average_amount: { amount: -6150 } as never, last_amount: { amount: 6150 } as never }), "inflow");
    assert.equal(r.averageAmount, 6150);
    assert.equal(r.lastAmount, 6150);
    assert.equal(r.direction, "inflow");
  });
  test("missing amounts stay null", () => {
    const r = recurringIn(stream({ average_amount: undefined, last_amount: undefined }), "outflow");
    assert.equal(r.averageAmount, null);
    assert.equal(r.lastAmount, null);
  });
  test("other fields", () => {
    const r = recurringIn(stream(), "outflow");
    assert.deepEqual(
      { id: r.externalId, acct: r.accountExternalId, m: r.merchant, c: r.category, f: r.frequency, n: r.predictedNextDate, a: r.isActive, s: r.status },
      { id: "s1", acct: "a1", m: "Netflix", c: "ENTERTAINMENT", f: "MONTHLY", n: "2026-12-03", a: true, s: "MATURE" },
    );
  });
});

describe("errors", () => {
  const plaidErr = (code: string, extra = {}) => ({ response: { data: { error_code: code, error_message: "technical", display_message: "friendly", ...extra } } });
  test("errCode digs the code out of an axios-style error", () => {
    assert.equal(errCode(plaidErr("ITEM_LOGIN_REQUIRED")), "ITEM_LOGIN_REQUIRED");
    assert.equal(errCode(new Error("boom")), undefined);
    assert.equal(errCode(null), undefined);
  });
  test("re-auth codes set needsReauth and carry a hint", () => {
    const e = toProviderError(plaidErr("ITEM_LOGIN_REQUIRED"));
    assert.ok(e instanceof ProviderError);
    assert.equal(e.needsReauth, true);
    assert.equal(e.code, "ITEM_LOGIN_REQUIRED");
    assert.match(e.hint ?? "", /Reconnect/);
    assert.equal(e.message, "ITEM_LOGIN_REQUIRED: friendly");
  });
  test("other codes are not re-auth; the display message is preferred over the technical one", () => {
    const e = toProviderError(plaidErr("INSTITUTION_DOWN"));
    assert.equal(e.needsReauth, false);
    assert.ok(e.hint);
    const f = toProviderError(plaidErr("RATE_LIMIT", { display_message: null }));
    assert.equal(f.message, "RATE_LIMIT: technical");
    assert.equal(f.hint, undefined);
  });
  test("a non-Plaid error keeps its message", () => {
    assert.equal(toProviderError(new Error("socket hang up")).message, "socket hang up");
    assert.equal(toProviderError("plain string").message, "plain string");
  });
});

describe("misc", () => {
  test("daysBefore", () => {
    assert.equal(daysBefore("2026-03-01", 1), "2026-02-28");
    assert.equal(daysBefore("2024-03-01", 1), "2024-02-29");
    assert.equal(daysBefore("2026-01-01", 30), "2025-12-02");
    assert.equal(daysBefore("2026-11-30", 0), "2026-11-30");
  });
  test("configFromEnv needs both keys; production only when asked", () => {
    const keep = { ...process.env };
    try {
      delete process.env.PLAID_CLIENT_ID; delete process.env.PLAID_SECRET; delete process.env.PLAID_ENV;
      assert.equal(plaidProvider.configFromEnv!(), undefined);
      process.env.PLAID_CLIENT_ID = "client-id-123";
      assert.equal(plaidProvider.configFromEnv!(), undefined);
      process.env.PLAID_SECRET = "secret-123456";
      assert.deepEqual(plaidProvider.configFromEnv!(), { clientId: "client-id-123", secret: "secret-123456", env: "sandbox" });
      process.env.PLAID_ENV = "production";
      assert.equal(plaidProvider.configFromEnv!()!.env, "production");
      process.env.PLAID_ENV = "development";
      assert.equal(plaidProvider.configFromEnv!()!.env, "sandbox");
    } finally {
      for (const k of ["PLAID_CLIENT_ID", "PLAID_SECRET", "PLAID_ENV"]) { if (keep[k] === undefined) delete process.env[k]; else process.env[k] = keep[k]; }
    }
  });
  test("configSchema validates keys", () => {
    const s = plaidProvider.configSchema!;
    assert.equal(s.safeParse({ clientId: "short", secret: "x".repeat(20), env: "sandbox" }).success, false);
    assert.equal(s.safeParse({ clientId: "x".repeat(20), secret: "x".repeat(20), env: "mars" }).success, false);
    assert.equal(s.safeParse({ clientId: "x".repeat(20), secret: "x".repeat(20), env: "production" }).success, true);
  });
});
