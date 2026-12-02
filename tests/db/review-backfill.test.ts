import { closeDb, resetData, startDb, T, W } from "../helpers/db";
import { baseBatch, makeFake } from "../helpers/fake-provider";
import { test, describe, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { getSetting, setSetting } from "../../lib/settings";
import { createConnection, syncAll } from "../../lib/sync";
import {
  INITIAL_REVIEW_BACKFILL_KEY,
  INITIAL_REVIEW_BACKFILL_VERSION,
  backfillInitialReviewed,
} from "../../lib/review-backfill";

const fake = makeFake("fakerevbackfill");

before(async () => {
  await startDb();
  fake.install();
});

beforeEach(async () => {
  await resetData();
  fake.install();
});

after(closeDb);

const reviewedAt = async (ext: string) =>
  (await T`select reviewed_at from fin_transactions where external_id = ${ext}`)[0].reviewed_at as string | null;

async function insertConn(id: string, createdAt: string, lastSyncedAt: string | null = null) {
  await W`
    insert into fin_connections (id, provider, external_id, institution_name, created_at, last_synced_at)
    values (${id}, 'fake', ${`ext-${id}`}, 'Test Bank', ${createdAt}, ${lastSyncedAt})`;
}

async function insertAcct(id: string, connId: string, snapDate?: string) {
  await W`
    insert into fin_accounts (id, connection_id, external_id, name, type)
    values (${id}, ${connId}, ${`ext-${id}`}, ${`Acct ${id}`}, 'depository')`;
  if (snapDate) {
    await W`
      insert into fin_balance_snapshots (account_id, date, current_cents)
      values (${id}, ${snapDate}, 10000)`;
  }
}

async function insertTx(opts: {
  connId: string;
  accountId: string;
  extId: string;
  date: string;
  updatedAt: string;
  reviewedAt?: string | null;
}) {
  await W`
    insert into fin_transactions (
      connection_id, external_id, account_id, date, amount_cents, description, merchant, reviewed_at, updated_at
    ) values (
      ${opts.connId}, ${opts.extId}, ${opts.accountId}, ${opts.date}, -1500, ${opts.extId}, ${opts.extId},
      ${opts.reviewedAt ?? null}, ${opts.updatedAt}
    )`;
}

describe("backfillInitialReviewed", () => {
  test("marks pre-first-sync and same-day first-sync transactions reviewed, leaves later-sync rows unreviewed", async () => {
    await setSetting("timezone", "America/Los_Angeles");
    // 2026-11-10T03:00:00.000Z is 2026-11-09 19:00 PST -> local date 2026-11-09
    const firstFinished = "2026-11-10T03:00:00.000Z";
    await insertConn("c1", "2026-11-10T02:55:00.000Z", "2026-11-12T12:00:00.000Z");
    await insertAcct("a1", "c1", "2026-11-09");

    await W`
      insert into fin_sync_runs (kind, connection_id, finished_at, ok, summary)
      values ('connect', 'c1', ${firstFinished}, 1, ${JSON.stringify([{ connection: "c1", transactions: { upserted: 2, removed: 0 }, errors: [] }])})`;

    await insertTx({ connId: "c1", accountId: "a1", extId: "hist", date: "2026-11-08", updatedAt: firstFinished });
    await insertTx({ connId: "c1", accountId: "a1", extId: "sameday-first", date: "2026-11-09", updatedAt: firstFinished });
    await insertTx({ connId: "c1", accountId: "a1", extId: "sameday-later", date: "2026-11-09", updatedAt: "2026-11-10T04:00:00.000Z" });
    await insertTx({ connId: "c1", accountId: "a1", extId: "future-later", date: "2026-11-11", updatedAt: "2026-11-11T12:00:00.000Z" });

    const stamp = "2026-12-01T00:00:00.000Z";
    const res = await backfillInitialReviewed({ now: stamp });
    assert.deepEqual(res, { skipped: false, updated: 2 });

    assert.equal(await reviewedAt("hist"), stamp);
    assert.equal(await reviewedAt("sameday-first"), stamp);
    assert.equal(await reviewedAt("sameday-later"), null);
    assert.equal(await reviewedAt("future-later"), null);
    assert.equal(await getSetting<number>(INITIAL_REVIEW_BACKFILL_KEY), INITIAL_REVIEW_BACKFILL_VERSION);
  });

  test("skips Plaid PRODUCT_NOT_READY 0-tx run and uses the run that actually imported transactions", async () => {
    await insertConn("c1", "2026-11-01T10:00:00.000Z");
    await insertAcct("a1", "c1", "2026-11-01");

    // Run 1: 0 transactions (PRODUCT_NOT_READY)
    await W`
      insert into fin_sync_runs (kind, connection_id, finished_at, ok, summary)
      values ('connect', 'c1', '2026-11-01T10:05:00.000Z', 1, ${JSON.stringify([{ connection: "c1", transactions: { upserted: 0, removed: 0 }, errors: [] }])})`;
    // Run 2: actual initial transaction import
    await W`
      insert into fin_sync_runs (kind, connection_id, finished_at, ok, summary)
      values ('webhook', 'c1', '2026-11-02T14:00:00.000Z', 1, ${JSON.stringify([{ connection: "c1", transactions: { upserted: 2, removed: 0 }, errors: [] }])})`;

    await insertTx({ connId: "c1", accountId: "a1", extId: "pnr-batch", date: "2026-11-02", updatedAt: "2026-11-02T14:00:00.000Z" });
    await insertTx({ connId: "c1", accountId: "a1", extId: "later-batch", date: "2026-11-02", updatedAt: "2026-11-03T09:00:00.000Z" });

    const res = await backfillInitialReviewed({ now: "2026-12-01T00:00:00.000Z" });
    assert.deepEqual(res, { skipped: false, updated: 1 });
    assert.equal(await reviewedAt("pnr-batch"), "2026-12-01T00:00:00.000Z");
    assert.equal(await reviewedAt("later-batch"), null);
  });

  test("resolves per-connection first completed run from multi-connection cron summary (connection_id IS NULL)", async () => {
    await insertConn("c1", "2026-11-01T00:00:00.000Z");
    await insertConn("c2", "2026-11-01T00:00:00.000Z");
    await insertAcct("a1", "c1", "2026-11-01");
    await insertAcct("a2", "c2", "2026-11-05");

    await W`
      insert into fin_sync_runs (kind, connection_id, finished_at, ok, summary)
      values ('cron', null, '2026-11-02T10:00:00.000Z', 1, ${JSON.stringify([
        { connection: "c1", transactions: { upserted: 1, removed: 0 }, errors: [] },
        { connection: "c2", transactions: { upserted: 0, removed: 0 }, errors: [] },
      ])})`;
    await W`
      insert into fin_sync_runs (kind, connection_id, finished_at, ok, summary)
      values ('cron', null, '2026-11-05T10:00:00.000Z', 1, ${JSON.stringify([
        { connection: "c1", transactions: { upserted: 1, removed: 0 }, errors: [] },
        { connection: "c2", transactions: { upserted: 1, removed: 0 }, errors: [] },
      ])})`;

    await insertTx({ connId: "c1", accountId: "a1", extId: "c1-old", date: "2026-11-02", updatedAt: "2026-11-02T10:00:00.000Z" });
    await insertTx({ connId: "c1", accountId: "a1", extId: "c1-new", date: "2026-11-05", updatedAt: "2026-11-05T10:00:00.000Z" });
    await insertTx({ connId: "c2", accountId: "a2", extId: "c2-old", date: "2026-11-05", updatedAt: "2026-11-05T10:00:00.000Z" });
    await insertTx({ connId: "c2", accountId: "a2", extId: "c2-new", date: "2026-11-06", updatedAt: "2026-11-06T10:00:00.000Z" });

    const res = await backfillInitialReviewed({ now: "2026-12-01T00:00:00.000Z" });
    assert.deepEqual(res, { skipped: false, updated: 2 });
    assert.equal(await reviewedAt("c1-old"), "2026-12-01T00:00:00.000Z");
    assert.equal(await reviewedAt("c1-new"), null);
    assert.equal(await reviewedAt("c2-old"), "2026-12-01T00:00:00.000Z");
    assert.equal(await reviewedAt("c2-new"), null);
  });

  test("account added later to an existing connection uses first_snap_date as cutoff", async () => {
    await insertConn("c1", "2026-11-01T10:00:00.000Z");
    await insertAcct("a1", "c1", "2026-11-01");
    await insertAcct("a2", "c1", "2026-11-15");

    await W`
      insert into fin_sync_runs (kind, connection_id, finished_at, ok, summary)
      values ('connect', 'c1', '2026-11-01T10:05:00.000Z', 1, ${JSON.stringify([{ connection: "c1", transactions: { upserted: 1, removed: 0 }, errors: [] }])})`;

    await insertTx({ connId: "c1", accountId: "a2", extId: "a2-before", date: "2026-11-14", updatedAt: "2026-11-15T10:00:00.000Z" });
    await insertTx({ connId: "c1", accountId: "a2", extId: "a2-after", date: "2026-11-16", updatedAt: "2026-11-16T10:00:00.000Z" });

    const res = await backfillInitialReviewed({ now: "2026-12-01T00:00:00.000Z" });
    assert.deepEqual(res, { skipped: false, updated: 1 });
    assert.equal(await reviewedAt("a2-before"), "2026-12-01T00:00:00.000Z");
    assert.equal(await reviewedAt("a2-after"), null);
  });

  test("falls back to connection created_at (never last_synced_at) when no fin_sync_runs exist, and never overwrites existing reviewed_at", async () => {
    await insertConn("c1", "2026-11-05T12:00:00.000Z", "2026-11-20T12:00:00.000Z");
    await insertAcct("a1", "c1", "2026-11-05");

    const existingStamp = "2026-11-06T00:00:00.000Z";
    await insertTx({ connId: "c1", accountId: "a1", extId: "already-rev", date: "2026-11-01", updatedAt: "2026-11-05T12:00:00.000Z", reviewedAt: existingStamp });
    await insertTx({ connId: "c1", accountId: "a1", extId: "before-created", date: "2026-11-04", updatedAt: "2026-11-05T12:00:00.000Z" });
    await insertTx({ connId: "c1", accountId: "a1", extId: "on-created", date: "2026-11-05", updatedAt: "2026-11-05T12:00:00.000Z" });
    await insertTx({ connId: "c1", accountId: "a1", extId: "before-last-synced", date: "2026-11-15", updatedAt: "2026-11-20T12:00:00.000Z" });

    const res = await backfillInitialReviewed({ now: "2026-12-01T00:00:00.000Z" });
    assert.deepEqual(res, { skipped: false, updated: 1 });
    assert.equal(await reviewedAt("already-rev"), existingStamp);
    assert.equal(await reviewedAt("before-created"), "2026-12-01T00:00:00.000Z");
    assert.equal(await reviewedAt("on-created"), null);
    assert.equal(await reviewedAt("before-last-synced"), null);
  });

  test("marker-gated idempotency: second call skips and never re-marks manually unreviewed rows; syncAll runs it once", async () => {
    const connId = await createConnection("fakerevbackfill", { externalId: "c-sync", institution: "Fake Bank" });
    fake.onSync = () =>
      baseBatch({
        transactions: {
          upsert: [
            { externalId: "t1", accountExternalId: "a1", date: "2026-11-01", amount: -10, description: "T1", merchant: "T1" },
          ],
        },
      });
    await syncAll("connect", { connectionId: connId });

    // Marker should be set automatically by syncAll
    assert.equal(await getSetting<number>(INITIAL_REVIEW_BACKFILL_KEY), INITIAL_REVIEW_BACKFILL_VERSION);

    // Simulate pre-feature historical unreviewed row and clear marker
    await W`delete from fin_settings where key = ${INITIAL_REVIEW_BACKFILL_KEY}`;
    await W`update fin_transactions set reviewed_at = null where external_id = 't1'`;

    fake.onSync = () =>
      baseBatch({
        transactions: {
          upsert: [
            { externalId: "t2", accountExternalId: "a1", date: "2099-01-01", amount: -20, description: "T2", merchant: "T2" },
          ],
        },
      });
    await syncAll("cron", { connectionId: connId });

    // t1 was backfilled by syncAll, t2 arrived in second sync so stays unreviewed
    assert.ok((await reviewedAt("t1")) !== null);
    assert.equal(await reviewedAt("t2"), null);
    assert.equal(await getSetting<number>(INITIAL_REVIEW_BACKFILL_KEY), INITIAL_REVIEW_BACKFILL_VERSION);

    // Owner manually un-reviews t1; subsequent backfillInitialReviewed() and syncAll() must skip and preserve null
    await W`update fin_transactions set reviewed_at = null where external_id = 't1'`;
    const rerun = await backfillInitialReviewed();
    assert.deepEqual(rerun, { skipped: true, updated: 0 });
    assert.equal(await reviewedAt("t1"), null);

    fake.onSync = () => baseBatch({ transactions: { upsert: [] } });
    await syncAll("cron", { connectionId: connId });
    assert.equal(await reviewedAt("t1"), null);
  });
});
