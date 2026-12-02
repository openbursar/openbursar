import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { closeDb, resetData, startDb, W } from "../helpers/db";
import { buildServer, mcpToolCount } from "../../lib/mcp";
import { saveQuery, validateQueryInput } from "../../lib/saved-queries";
import { registerPlugins } from "../../lib/plugin/registry";
import { serveMcp } from "../../src/mcp-endpoint";

before(async () => {
  await startDb();
  await resetData();
});
after(async () => {
  registerPlugins([]);
  await closeDb();
});
beforeEach(async () => {
  registerPlugins([]);
  await W`delete from fin_saved_queries`;
});

let rid = 0;
async function listTools(): Promise<string[]> {
  const res = await serveMcp(new Request("http://localhost/api/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rid, method: "tools/list", params: {} }),
  }), buildServer);
  assert.equal(res.status, 200);
  const body = (await res.json()) as { result: { tools: { name: string }[] } };
  return body.result.tools.map((t) => t.name);
}

describe("mcpToolCount", () => {
  test("matches tools/list on empty database (11 core + list_saved_queries)", async () => {
    const tools = await listTools();
    assert.equal(tools.length, 12);
    assert.equal(await mcpToolCount(), tools.length);
  });

  test("counts only exposed saved queries", async () => {
    const q1 = await validateQueryInput({ slug: "exposed_one", title: "Exposed", description: "d", sql: "select 1 as x", params: [], expose_as_tool: true, show_on_dashboard: false });
    const q2 = await validateQueryInput({ slug: "hidden_one", title: "Hidden", description: "d", sql: "select 2 as x", params: [], expose_as_tool: false, show_on_dashboard: false });
    await saveQuery(null, q1);
    await saveQuery(null, q2);
    const tools = await listTools();
    assert.equal(tools.length, 13);
    assert.equal(await mcpToolCount(), tools.length);
  });

  test("includes plugin tools", async () => {
    registerPlugins([{
      source: "test/demo_plug",
      module: {
        default: {
          id: "demo_plug",
          version: "1.0.0",
          apiVersion: 1,
          tools: [
            { name: "alpha", title: "Alpha", description: "d", params: [], run: async () => "ok" },
            { name: "beta", title: "Beta", description: "d", params: [], run: async () => "ok" },
          ],
        },
      },
    }]);
    const tools = await listTools();
    assert.equal(tools.length, 14);
    assert.equal(await mcpToolCount(), tools.length);
  });
});
