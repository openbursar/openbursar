// SimpleFIN holdings through syncAll against a real database, with fetch stubbed.
import { closeDb, count, resetData } from "../helpers/db";
import { test, describe, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { db } from "../../lib/db";
import { createConnection, syncAll } from "../../lib/sync";

const realFetch = globalThis.fetch;
const NOW = Math.floor(Date.now() / 1000);
const ACCESS = "https://u1:p1@bridge.example.org/simplefin";
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

let payload: unknown = {};
beforeEach(async () => {
  await resetData();
  globalThis.fetch = (async () => json(payload)) as typeof fetch;
});
after(async () => { globalThis.fetch = realFetch; await closeDb(); });

const brokerage = (holdings?: unknown[]) => ({
  id: "brk-1", name: "Individual Brokerage", currency: "USD", balance: "12000.00", "available-balance": "500.00", "balance-date": NOW,
  org: { name: "Test Broker" }, transactions: [], ...(holdings ? { holdings } : {}),
});
const checking = { id: "chk-1", name: "Everyday Checking", currency: "USD", balance: "100.00", "balance-date": NOW, org: { name: "Test Broker" }, transactions: [] };
const lot = (o: Record<string, unknown>) => ({ id: crypto.randomUUID(), created: NOW, currency: "USD", ...o });

const connect = () => createConnection("simplefin", { externalId: "sf-holdings-test", institution: "SimpleFIN", secret: ACCESS });

describe("SimpleFIN holdings", () => {
  test("holdings land in agent.holdings and the account is typed investment", async () => {
    payload = { errors: [], accounts: [checking, brokerage([
      lot({ symbol: "AAPL", description: "Apple Inc", shares: "10", market_value: "1900.50", cost_basis: "1500" }),
      lot({ symbol: "AAPL", description: "Apple Inc", shares: "5", market_value: "950.25", cost_basis: "800" }),
      lot({ symbol: "VTI", description: "Vanguard Total Stock Market", shares: "20.5", market_value: "5000", cost_basis: "4200.75" }),
      lot({ description: "Private Fund LP", shares: "1", market_value: "300", cost_basis: "250" }),
    ])] };
    const id = await connect();
    const [r] = await syncAll("connect", { connectionId: id });
    assert.deepEqual(r.errors, []);
    assert.equal(r.holdings, 3, "two AAPL lots are one position");

    const accts = await db()`select external_id, type from fin.accounts where connection_id = ${id} order by external_id`;
    assert.deepEqual(accts.map((a) => [a.external_id, a.type]), [["brk-1", "investment"], ["chk-1", "depository"]]);

    const rows = await db()`select ticker, security, quantity, price, value, cost_basis, currency, account from agent.holdings order by value desc`;
    assert.equal(rows.length, 3);
    const [vti, aapl, fund] = rows;
    assert.equal(vti.ticker, "VTI"); assert.equal(Number(vti.quantity), 20.5); assert.equal(Number(vti.value), 5000); assert.equal(Number(vti.cost_basis), 4200.75);
    assert.equal(vti.account, "Individual Brokerage"); assert.equal(vti.currency, "USD"); assert.equal(vti.security, "Vanguard Total Stock Market");
    assert.equal(aapl.ticker, "AAPL"); assert.equal(Number(aapl.quantity), 15); assert.equal(Number(aapl.value), 2850.75); assert.equal(Number(aapl.cost_basis), 2300);
    assert.ok(Math.abs(Number(aapl.price) - 190.05) < 1e-6);
    assert.equal(fund.ticker, null); assert.equal(fund.security, "Private Fund LP");

    const sec = await db()`select external_id from fin.securities where provider = 'simplefin' order by external_id`;
    assert.ok(sec.some((s) => s.external_id === "AAPL:USD") && sec.some((s) => s.external_id === "VTI:USD"));
  });

  test("a second sync replaces today's positions and keeps security ids stable", async () => {
    payload = { errors: [], accounts: [brokerage([lot({ symbol: "AAPL", description: "Apple", shares: "10", market_value: "1000", cost_basis: "900" })])] };
    const id = await connect();
    await syncAll("connect", { connectionId: id });
    payload = { errors: [], accounts: [brokerage([lot({ symbol: "AAPL", description: "Apple", shares: "12", market_value: "1300", cost_basis: "900" })])] };
    await syncAll("refresh", { connectionId: id });
    const rows = await db()`select quantity, value from agent.holdings`;
    assert.equal(rows.length, 1);
    assert.equal(Number(rows[0].quantity), 12); assert.equal(Number(rows[0].value), 1300);
    assert.equal(await count("securities"), 1);
  });

  test("without holdings nothing changes: no securities, no holdings, accounts typed by name", async () => {
    payload = { errors: [], accounts: [checking, brokerage()] };
    const id = await connect();
    const [r] = await syncAll("connect", { connectionId: id });
    assert.deepEqual(r.errors, []);
    assert.equal(r.holdings, undefined);
    assert.equal(await count("securities"), 0);
    assert.equal(await count("holding_snapshots"), 0);
    const accts = await db()`select external_id, type from fin.accounts where connection_id = ${id} order by external_id`;
    assert.deepEqual(accts.map((a) => [a.external_id, a.type]), [["brk-1", "investment"], ["chk-1", "depository"]], "'Brokerage' is still recognised by name");
  });
});
