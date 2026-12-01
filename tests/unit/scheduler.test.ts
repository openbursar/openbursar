// The Node scheduler (staleness-based, injected clock, demo provider) and the `backup` command.
process.env.OB_TEST_DB = "node"; // the scheduler is Node-only; use node:sqlite for speed
import { closeDb, count, resetData, seedDemo, startDb, T, W } from "../helpers/db";
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { getEnv } from "../../lib/db";
import { setBenchmarkEnabled } from "../../lib/benchmark";
import { createConnection } from "../../lib/sync";
import { createScheduler, backupDatabase, runBackupCommand, STALE_MS } from "../../lib/runtime/scheduler";
import { createWaitUntil } from "../../lib/runtime/wait-until";
import { migrate } from "../../lib/runtime/migrate";
import { openNodeSqlite } from "../../lib/runtime/node-sqlite";
import { baseBatch, deferred, makeFake } from "../helpers/fake-provider";

const H = 3_600_000, DAY = 24 * H;
// The scheduler tests must never reach the network: the benchmark refresh runs inside a sync and would call FRED.
const realFetch = globalThis.fetch;
const fetched: string[] = [];
before(async () => {
  globalThis.fetch = (async (u: string | URL | Request) => { fetched.push(String(u)); throw new Error("network disabled in scheduler tests"); }) as typeof fetch;
  await startDb();
});
beforeEach(async () => { await resetData(); await setBenchmarkEnabled(false); }); // benchmark off: no FRED call; the fetch stub is the backstop
after(async () => { globalThis.fetch = realFetch; await closeDb(); });

const cronRuns = async () => Number((await T`select count(*) as n from fin_sync_runs where kind = 'cron'`)[0].n);
function make(over: { enabled?: boolean } = {}) {
  let t = Date.now();
  const bg = createWaitUntil();
  const sched = createScheduler({ env: getEnv(), bg, now: () => t, log: () => {}, ...over });
  return { sched, bg, advance: (ms: number) => { t += ms; }, clock: () => t };
}

describe("scheduler", () => {
  test("a tick with no cron run in 20 h writes one fin_sync_runs row of kind cron", async () => {
    await seedDemo();
    assert.equal(await cronRuns(), 0);
    const { sched } = make();
    assert.equal(await sched.tick(), true);
    assert.equal(await cronRuns(), 1);
    const [run] = await T`select finished_at, ok from fin_sync_runs where kind = 'cron'`;
    assert.ok(run.finished_at && run.ok === 1);
  });

  test("a run older than 20 h is stale; one inside the window is not", async () => {
    await seedDemo();
    await W`insert into fin_sync_runs (kind, started_at) values ('cron', ${new Date(Date.now() - 19 * H).toISOString()})`;
    const a = make();
    assert.equal(await a.sched.tick(), false);
    assert.equal(await cronRuns(), 1);
    a.advance(2 * H); // now 21 h since the last run
    assert.equal(await a.sched.tick(), true);
    assert.equal(await cronRuns(), 2);
    assert.equal(STALE_MS, 20 * H);
  });

  test("a second tick 5 minutes later writes none", async () => {
    await seedDemo();
    const { sched, advance } = make();
    await sched.tick();
    advance(5 * 60_000);
    assert.equal(await sched.tick(), false);
    assert.equal(await cronRuns(), 1);
  });

  test("a clock jump of 3 days produces exactly one run", async () => {
    await seedDemo();
    const { sched, advance } = make();
    await sched.tick();
    advance(3 * DAY);
    assert.equal(await sched.tick(), true);
    advance(5 * 60_000);
    assert.equal(await sched.tick(), false);
    assert.equal(await sched.tick(), false);
    assert.equal(await cronRuns(), 2); // the first, plus exactly one after the jump
  });

  test("overlapping ticks run one sync", async () => {
    await seedDemo();
    const { sched } = make();
    const [a, b] = await Promise.all([sched.tick(), sched.tick()]);
    assert.equal(a, true);
    assert.equal(b, true); // the same in-flight tick
    assert.equal(await cronRuns(), 1);
  });

  test("OB_SYNC=off produces none", async () => {
    await seedDemo();
    const { sched, advance } = make({ enabled: false });
    sched.start();
    assert.equal(await sched.tick(), false);
    advance(3 * DAY);
    assert.equal(await sched.tick(), false);
    sched.stop();
    assert.equal(await cronRuns(), 0);
    // and the env switch is what turns it off by default
    const prev = process.env.OB_SYNC;
    process.env.OB_SYNC = "off";
    try {
      const s = createScheduler({ env: getEnv(), bg: createWaitUntil(), log: () => {} });
      assert.equal(await s.tick(), false);
    } finally { if (prev === undefined) delete process.env.OB_SYNC; else process.env.OB_SYNC = prev; }
    assert.equal(await cronRuns(), 0);
  });

  test("with no connections nothing is written", async () => {
    const { sched } = make();
    await sched.tick();
    assert.equal(await cronRuns(), 0);
  });

  test("SIGTERM during a sync lets the batch commit", async () => {
    const fake = makeFake().install();
    await createConnection("fake", { externalId: "fake-1", institution: "Fake Bank", secret: "tok" });
    const gate = deferred();
    const started = deferred();
    fake.onSync = async () => { started.resolve(); await gate.promise; return baseBatch(); };
    const { sched, bg } = make();
    const ticking = sched.tick();
    await started.promise;
    assert.equal(await count("accounts"), 0);
    // what node.ts does on SIGTERM
    sched.stop();
    const drained = bg.drain(10_000);
    gate.resolve();
    await drained;
    await ticking;
    assert.equal(bg.pending, 0);
    assert.equal(await count("accounts"), 1, "the in-flight batch was committed");
    const [run] = await T`select finished_at, ok from fin_sync_runs where kind = 'cron'`;
    assert.ok(run.finished_at && run.ok === 1);
  });
});

describe("backup", () => {
  let dir: string;
  before(() => { dir = mkdtempSync(path.join(tmpdir(), "ob-backup-")); });
  after(() => rmSync(dir, { recursive: true, force: true }));

  test("backup produces a file that opens and has the same row counts", async () => {
    const file = path.join(dir, "live.db");
    const db = openNodeSqlite(file);
    await migrate(db, path.resolve(import.meta.dirname, "../../migrations"));
    db.raw.exec("insert into fin_connections (id, provider, external_id, institution_name) values ('c1','demo','x','Bank'), ('c2','demo','y','Bank2')");
    db.raw.exec("insert into fin_sync_runs (kind) values ('cron'), ('cron'), ('refresh')");
    const tables = (db.raw.prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name").all() as { name: string }[]).map((r) => r.name);
    const counts = (d: DatabaseSync) => Object.fromEntries(tables.map((t) => [t, (d.prepare(`select count(*) as n from "${t}"`).get() as { n: number }).n]));
    const before = counts(db.raw);
    assert.ok(before.fin_sync_runs === 3 && before.fin_connections === 2);

    const dest = path.join(dir, "out", "copy.db");
    assert.equal(runBackupCommand([dest], { OB_DB_PATH: file }), 0);
    assert.ok(existsSync(dest));
    const copy = new DatabaseSync(dest, { readOnly: true });
    assert.equal((copy.prepare("pragma integrity_check").get() as { integrity_check: string }).integrity_check, "ok");
    assert.deepEqual(counts(copy), before);
    copy.close();
    db.close();
  });

  test("backup defaults to a timestamped file next to the database and refuses to overwrite", () => {
    const file = path.join(dir, "d2", "live.db");
    mkdirSync(path.dirname(file), { recursive: true });
    const d2 = openNodeSqlite(file, { wal: false });
    d2.raw.exec("create table t (x)");
    d2.close();
    const out = backupDatabase(file, undefined, new Date("2026-01-02T03:04:05Z"));
    assert.equal(out, path.join(dir, "d2", "backups", "openbursar-20260102-030405.db"));
    assert.throws(() => backupDatabase(file, out), /already exists/);
    assert.equal(runBackupCommand([], { OB_DB_PATH: path.join(dir, "missing.db") }), 1);
  });
});

test("guard: no scheduler test attempted a real fetch to fred.stlouisfed.org", () => {
  assert.deepEqual(fetched.filter((u) => u.includes("fred.stlouisfed.org")), []);
});
