// The agent_* views are a public contract (docs/extensibility.md section 9). docs/contracts/agent-v1.json is the
// snapshot of `pragma table_info` for every agent_* view: within version 1 columns may be added (append to the
// snapshot deliberately) but never removed, renamed or reordered.
// Regenerate after an intentional additive change: UPDATE_CONTRACT=1 npm run test:db
import { closeDb, startDb, T } from "../helpers/db";
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { openNodeSqlite } from "../../lib/runtime/node-sqlite";
import { migrate } from "../../lib/runtime/migrate";
import { readonlyQuery } from "../../lib/db";
import { AGENT_VIEWS } from "../../lib/sql-sandbox";

const SNAPSHOT = "docs/contracts/agent-v1.json";
type Snapshot = { contract: string; version: number; views: Record<string, { name: string; type: string }[]> };

type Info = { all(sql: string): Promise<Record<string, unknown>[]> };
const live = (): Info => ({ all: (q) => T([q] as unknown as TemplateStringsArray) });

/** Current columns of every agent_* view, in order (pragma table_info). */
async function describeViews(db: Info): Promise<Record<string, { name: string; type: string }[]>> {
  const names = (await db.all("select name from sqlite_master where type = 'view' and name like 'agent\\_%' escape '\\' order by name")).map((r) => String(r.name));
  const out: Record<string, { name: string; type: string }[]> = {};
  for (const v of names) out[v] = (await db.all(`select name, type from pragma_table_info('${v}') order by cid`)).map((c) => ({ name: String(c.name), type: String(c.type) }));
  return out;
}

/** Problems found comparing a snapshot to the live views: removed views, removed/renamed/reordered columns, and
 *  (strictly) columns or views the snapshot does not list yet. Empty array = identical. */
export function compareContract(snapshot: Snapshot["views"], current: Snapshot["views"]): string[] {
  const problems: string[] = [];
  for (const [view, cols] of Object.entries(snapshot)) {
    const now = current[view];
    if (!now) { problems.push(`view ${view} is missing`); continue; }
    cols.forEach((c, i) => {
      if (now[i]?.name !== c.name) problems.push(`${view}: column ${i} is "${now[i]?.name ?? "(none)"}", contract says "${c.name}"` + (now.some((n) => n.name === c.name) ? "" : ` (column "${c.name}" removed or renamed)`));
    });
    for (const extra of now.slice(cols.length)) problems.push(`${view}: new column "${extra.name}" is not in the snapshot (additive change: add it to ${SNAPSHOT})`);
  }
  for (const view of Object.keys(current)) if (!snapshot[view]) problems.push(`view ${view} is not in the snapshot (add it to ${SNAPSHOT})`);
  return problems;
}

let db: Info;
before(async () => { await startDb(); db = live(); });
after(closeDb);

describe("agent_* contract snapshot", () => {
  test("the snapshot equals pragma table_info of every agent_* view", async () => {
    const current = await describeViews(db);
    if (process.env.UPDATE_CONTRACT === "1") {
      const snap: Snapshot = { contract: "agent", version: 1, views: current };
      writeFileSync(SNAPSHOT, JSON.stringify(snap, null, 2) + "\n");
    }
    const snap = JSON.parse(readFileSync(SNAPSHOT, "utf8")) as Snapshot;
    assert.equal(snap.version, 1);
    assert.deepEqual(compareContract(snap.views, current), []);
    assert.deepEqual(Object.keys(snap.views).sort(), [...AGENT_VIEWS].sort(), "snapshot covers exactly AGENT_VIEWS");
  });

  test("a view recreated without a column is reported by the comparison", async () => {
    const scratch = openNodeSqlite(":memory:");
    try {
      await migrate(scratch);
      const sdb: Info = { all: async (q) => (await scratch.prepare(q).all()).results as Record<string, unknown>[] };
      const snap = JSON.parse(readFileSync(SNAPSHOT, "utf8")) as Snapshot;
      assert.deepEqual(compareContract(snap.views, await describeViews(sdb)), [], "scratch database starts clean");
      await scratch.prepare("drop view agent_net_worth_daily").run();
      await scratch.prepare("create view agent_net_worth_daily as select date, assets, liabilities from (select 1 as date, 2 as assets, 3 as liabilities)").run(); // net_worth dropped
      const problems = compareContract(snap.views, await describeViews(sdb));
      assert.ok(problems.some((p) => /agent_net_worth_daily.*net_worth.*removed or renamed/.test(p)), problems.join("\n"));
      // a renamed column and a removed view are caught too
      await scratch.prepare("drop view agent_net_worth_daily").run();
      assert.ok(compareContract(snap.views, await describeViews(sdb)).some((p) => /agent_net_worth_daily is missing/.test(p)));
    } finally { scratch.close(); }
  });
});

describe("agent_meta", () => {
  test("select * from agent_meta works through query_sql", async () => {
    const r = await readonlyQuery("select * from agent_meta");
    assert.equal(r.rows.length, 1);
    assert.deepEqual(Object.keys(r.rows[0]), ["schema_version", "app_version", "base_currency", "timezone"]);
    assert.equal(r.rows[0].schema_version, 1);
    assert.match(String(r.rows[0].app_version), /^\d+\.\d+\.\d+/);
    assert.equal(typeof r.rows[0].base_currency, "string");
    assert.equal(typeof r.rows[0].timezone, "string");
  });
});
