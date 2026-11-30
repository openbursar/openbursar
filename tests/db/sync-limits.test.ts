// D1 limits: the test binding rejects more than 100 bound parameters per statement (as production D1 does).
import { closeDb, count, resetData, startDb, T } from "../helpers/db";
import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { createConnection, syncConnection, toCents } from "../../lib/sync";
import { baseBatch, makeFake } from "../helpers/fake-provider";

const fake = makeFake();
before(async () => { await startDb(); fake.install(); });
beforeEach(async () => { await resetData(); fake.install(); });
after(closeDb);

test("thousands of rows, hundreds of removals and rules still apply, each in few statements", async () => {
  const id = await createConnection("fake", { externalId: "fake-1", institution: "Fake Bank", secret: "tok" });
  const mk = (i: number) => ({ externalId: `bulk-${i}`, accountExternalId: "a1", date: "2026-10-01", amount: -(i + 1) / 100, currency: "USD", description: `BULK ${i}`, merchant: `Bulk ${i % 7}` });
  fake.onSync = () => baseBatch({ transactions: { upsert: Array.from({ length: 1500 }, (_, i) => mk(i)) } });
  await T`insert into fin_rules (id, name, match, action) values (${crypto.randomUUID()}, 'bulk', '{"merchant_contains":"bulk 3"}', '{"category":"TRAVEL"}')`;
  const s = await syncConnection(id, "connect");
  assert.deepEqual(s.errors, []);
  assert.equal(await count("transactions"), 1500);
  assert.equal(await count("transactions", "category_rule = 'TRAVEL'"), Array.from({ length: 1500 }, (_, i) => i).filter((i) => i % 7 === 3).length);
  assert.equal((await T`select amount_cents from fin_transactions where external_id = 'bulk-0'`)[0].amount_cents, -1);
  fake.onSync = () => baseBatch({ transactions: { upsert: [], removeExternalIds: Array.from({ length: 900 }, (_, i) => `bulk-${i}`) } });
  await syncConnection(id, "webhook");
  assert.equal(await count("transactions"), 600);
});

test("provider floats become exact integer cents", () => {
  assert.deepEqual([1.005, -0.29, 19.99, 0.1 + 0.2, -1234.5, 1e-9, null, undefined].map(toCents), [101, -29, 1999, 30, -123450, 0, null, null]);
});
