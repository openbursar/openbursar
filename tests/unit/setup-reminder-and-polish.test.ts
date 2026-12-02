import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { ConnectWatcher } from "../../src/islands/connect-ai";
import { formatSetupReminder, isCashPosition, SyncStatus } from "../../src/ui/ui";

describe("formatSetupReminder", () => {
  test("formats Setup <done> of <total> for the 7-step checklist", () => {
    assert.deepEqual(formatSetupReminder(4, 7), { kind: "setup", text: "Setup 4 of 7" });
    assert.deepEqual(formatSetupReminder(5, 7), { kind: "setup", text: "Setup 5 of 7" });
  });

  test("defaults total to 7 when omitted", () => {
    assert.deepEqual(formatSetupReminder(2), { kind: "setup", text: "Setup 2 of 7" });
  });
});

describe("SyncStatus", () => {
  test("renders setup reminder as a link to /setup with ms-setup class", () => {
    const html = String(
      SyncStatus({
        conns: [],
        line: { kind: "setup", text: "Setup 4 of 7" },
      }),
    );
    assert.ok(html.includes('<a href="/setup" class="ms ms-setup"><span>Setup 4 of 7</span></a>'), html);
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
