import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { ConnectWatcher } from "../../src/islands/connect-ai";
import { formatSetupReminder, isCashPosition, SyncStatus } from "../../src/ui/ui";

describe("formatSetupReminder", () => {
  test("returns Setup 2 of 5 for signed-in + passkey with no source, connection, or MCP", () => {
    assert.deepEqual(
      formatSetupReminder({ hasConnection: false, hasPasskey: true, hasDataSource: false, hasMcp: false }),
      { kind: "setup", text: "Setup 2 of 5" },
    );
  });

  test("returns Setup 3 of 5 when data source is configured", () => {
    assert.deepEqual(
      formatSetupReminder({ hasConnection: false, hasPasskey: true, hasDataSource: true, hasMcp: false }),
      { kind: "setup", text: "Setup 3 of 5" },
    );
  });

  test("returns Setup 3 of 5 when MCP is connected", () => {
    assert.deepEqual(
      formatSetupReminder({ hasConnection: false, hasPasskey: true, hasDataSource: false, hasMcp: true }),
      { kind: "setup", text: "Setup 3 of 5" },
    );
  });

  test("returns null once a connection exists", () => {
    assert.equal(
      formatSetupReminder({ hasConnection: true, hasPasskey: true, hasDataSource: true, hasMcp: true }),
      null,
    );
  });
});

describe("SyncStatus", () => {
  test("renders setup reminder as a link to /setup with ms-setup class", () => {
    const html = String(
      SyncStatus({
        conns: [],
        line: { kind: "setup", text: "Setup 2 of 5" },
      }),
    );
    assert.ok(html.includes('<a href="/setup" class="ms ms-setup"><span>Setup 2 of 5</span></a>'), html);
  });
});

describe("isCashPosition", () => {
  test("returns true for currency and cash positions", () => {
    assert.equal(isCashPosition({ ticker: "CUR:USD", security_type: "equity" }), true);
    assert.equal(isCashPosition({ ticker: "cur:eur" }), true);
    assert.equal(isCashPosition({ ticker: "VMFXX", security_type: "cash" }), true);
    assert.equal(isCashPosition({ ticker: "USD", security_type: "Cash" }), true);
    assert.equal(isCashPosition({ ticker: "$" }), true);
  });

  test("returns false for equity and ETF positions", () => {
    assert.equal(isCashPosition({ ticker: "VTI", security_type: "etf" }), false);
    assert.equal(isCashPosition({ ticker: "VT", security_type: "etf" }), false);
    assert.equal(isCashPosition({ ticker: "AAPL", security_type: "equity" }), false);
  });
});

describe("ConnectWatcher", () => {
  test("renders the waiting-state heading initially", () => {
    const html = String(ConnectWatcher({ initialGrantIds: [] }));
    assert.ok(html.includes("This page updates when an assistant connects."), html);
  });
});
