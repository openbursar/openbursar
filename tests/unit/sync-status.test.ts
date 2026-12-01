import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { formatSyncLine, SyncStatus, type ConnStatus } from "../../src/ui/ui";

const ok = (last_synced_at: string | null): ConnStatus => ({ status: "ok", last_synced_at });

describe("formatSyncLine", () => {
  test("today: formats clock time in household timezone", () => {
    const now = Date.parse("2026-12-01T16:16:00Z");
    const res = formatSyncLine([ok("2026-12-01T06:12:00Z")], "UTC", now);
    assert.deepEqual(res, {
      kind: "ok",
      text: "Synced",
      time: {
        label: "6:12 AM",
        datetime: "2026-12-01T06:12:00.000Z",
        title: "Tuesday 1 December 2026, 6:12 AM UTC",
      },
    });
  });

  test("yesterday and under 24h ago: Synced yesterday + clock time", () => {
    const now = Date.parse("2026-12-01T16:16:00Z");
    const res = formatSyncLine([ok("2026-11-30T21:40:00Z")], "UTC", now);
    assert.equal(res.kind, "ok");
    assert.equal(res.text, "Synced yesterday");
    assert.equal(res.time?.label, "9:40 PM");
    assert.equal(res.time?.datetime, "2026-11-30T21:40:00.000Z");
    assert.equal(res.time?.title, "Monday 30 November 2026, 9:40 PM UTC");
  });

  test("yesterday by calendar date but over 24h ago: Last sync + day month", () => {
    // 26 hours ago, still yesterday (Nov 30 vs Dec 1) in UTC.
    const now = Date.parse("2026-12-01T23:00:00Z");
    const res = formatSyncLine([ok("2026-11-30T21:00:00Z")], "UTC", now);
    assert.equal(res.kind, "stale");
    assert.equal(res.text, "Last sync");
    assert.equal(res.time?.label, "30 Nov");
  });

  test("over 24h ago: Last sync + day month", () => {
    const now = Date.parse("2026-12-01T16:16:00Z");
    const res = formatSyncLine([ok("2026-11-26T14:00:00Z")], "UTC", now);
    assert.equal(res.kind, "stale");
    assert.equal(res.text, "Last sync");
    assert.equal(res.time?.label, "26 Nov");
    assert.equal(res.time?.datetime, "2026-11-26T14:00:00.000Z");
  });

  test("oldest of several connections governs both text and staleness", () => {
    const now = Date.parse("2026-12-01T16:16:00Z");
    const conns = [
      ok("2026-12-01T16:10:00Z"), // newest: today
      ok("2026-11-26T14:00:00Z"), // oldest: over 24h
    ];
    const stale = formatSyncLine(conns, "UTC", now);
    assert.equal(stale.kind, "stale");
    assert.equal(stale.text, "Last sync");
    assert.equal(stale.time?.label, "26 Nov");

    const bothToday = formatSyncLine([
      ok("2026-12-01T16:10:00Z"),
      ok("2026-12-01T06:12:00Z"),
    ], "UTC", now);
    assert.equal(bothToday.kind, "ok");
    assert.equal(bothToday.text, "Synced");
    assert.equal(bothToday.time?.label, "6:12 AM");
  });

  test("non-UTC timezone where UTC date and local date differ", () => {
    // 2026-12-01T06:12:00Z is Nov 30 at 10:12 PM in America/Los_Angeles (PST, UTC-8),
    // while 2026-12-01T16:16:00Z is Dec 1 at 8:16 AM in America/Los_Angeles.
    // In UTC both are Dec 1 ("Synced"), but in LA the sync was yesterday ("Synced yesterday 10:12 PM").
    const now = Date.parse("2026-12-01T16:16:00Z");
    const sync = "2026-12-01T06:12:00Z";
    const utc = formatSyncLine([ok(sync)], "UTC", now);
    assert.equal(utc.text, "Synced");
    assert.equal(utc.time?.label, "6:12 AM");

    const la = formatSyncLine([ok(sync)], "America/Los_Angeles", now);
    assert.equal(la.kind, "ok");
    assert.equal(la.text, "Synced yesterday");
    assert.equal(la.time?.label, "10:12 PM");
    assert.equal(la.time?.title, "Monday 30 November 2026, 10:12 PM PST");
  });

  test("non-synced states keep existing wording", () => {
    const now = Date.parse("2026-12-01T16:16:00Z");
    assert.deepEqual(formatSyncLine([], "UTC", now), { kind: "none", text: "Not connected" });
    assert.deepEqual(formatSyncLine([{ status: "ok", last_synced_at: null, syncing: true }], "UTC", now), { kind: "busy", text: "Syncing" });
    assert.deepEqual(formatSyncLine([{ status: "needs_reauth", last_synced_at: "2026-12-01T06:12:00Z" }], "UTC", now), { kind: "warn", text: "1 connection needs sign-in" });
    assert.deepEqual(formatSyncLine([ok("2026-12-01T06:12:00Z"), ok(null)], "UTC", now), { kind: "stale", text: "Never synced" });
  });
});

describe("SyncStatus markup", () => {
  test("wraps time in <time datetime title>", () => {
    const now = Date.parse("2026-12-01T16:16:00Z");
    const html = String(SyncStatus({ conns: [ok("2026-12-01T06:12:00Z")], timezone: "UTC", now }));
    assert.match(html, /class="ms ms-ok"/);
    assert.match(html, /Synced <time datetime="2026-12-01T06:12:00\.000Z" title="Tuesday 1 December 2026, 6:12 AM UTC">6:12 AM<\/time>/);
  });
});
