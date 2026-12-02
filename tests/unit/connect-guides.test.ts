import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseConnectGuides } from "../../scripts/gen-connect-guides.mjs";
import { CONNECT_GUIDES } from "../../src/ui/connect-guides";
import { fillMcpUrl, isLocalOrigin, mcpUrl } from "../../src/ui/connect-ai";

const root = path.resolve(import.meta.dirname, "../..");

describe("connect-guides parser and helpers", () => {
  it("matches src/ui/connect-guides.ts against docs/connect-your-assistant.md with zero drift", () => {
    const md = readFileSync(path.join(root, "docs/connect-your-assistant.md"), "utf8");
    const parsed = parseConnectGuides(md);
    assert.deepEqual(parsed, CONNECT_GUIDES);
    assert.equal(CONNECT_GUIDES.checkedDate, "1 December 2026");
  });

  it("preserves exact group order, Docs spelling, and unverified marks", () => {
    assert.deepEqual(
      CONNECT_GUIDES.groups.map((g) => g.title),
      ["Personal agents", "Claude and ChatGPT", "Terminal agents", "Other MCP clients"],
    );
    assert.deepEqual(
      CONNECT_GUIDES.groups.map((g) => g.clients.map((c) => c.name)),
      [
        ["Claude Duet", "dots in ChatGPT", "Muse"],
        ["Claude", "ChatGPT"],
        ["Claude Code", "Gemini CLI"],
        ["Mistral", "VS Code", "Goose, Zed and others"],
      ],
    );

    const allClients = CONNECT_GUIDES.groups.flatMap((g) => g.clients);
    for (const id of ["claude", "chatgpt", "claude-code", "gemini-cli", "vs-code", "other-mcp"]) {
      const c = allClients.find((x) => x.id === id);
      assert.ok(c, `missing client ${id}`);
      const text = [
        ...c.steps.flat().map((r) => r.text),
        ...(c.note ?? []).map((r) => r.text),
      ].join(" ");
      assert.match(text, /unverified/i, `${id} keeps unverified mark from docs`);
    }
  });

  it("formats MCP URLs, detects local origins, and substitutes placeholders", () => {
    assert.equal(mcpUrl("https://bursar.example.com"), "https://bursar.example.com/api/mcp");
    assert.equal(mcpUrl("http://localhost:3000/"), "http://localhost:3000/api/mcp");
    assert.equal(isLocalOrigin("http://localhost:3000"), true);
    assert.equal(isLocalOrigin("https://bursar.example.com"), false);
    assert.equal(
      fillMcpUrl("claude mcp add --transport http openbursar https://<your-site>/api/mcp", "https://bursar.example.com/api/mcp"),
      "claude mcp add --transport http openbursar https://bursar.example.com/api/mcp",
    );
  });
});
