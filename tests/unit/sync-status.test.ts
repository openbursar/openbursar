import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { formatSyncLine, isLongSync, SyncStatus, type ConnStatus } from "../../src/ui/ui";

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

  test("invalid or empty timezone falls back to UTC", () => {
    const now = Date.parse("2026-12-01T16:16:00Z");
    const utc = formatSyncLine([ok("2026-12-01T06:12:00Z")], "UTC", now);
    assert.deepEqual(formatSyncLine([ok("2026-12-01T06:12:00Z")], "Not/AZone", now), utc);
    assert.deepEqual(formatSyncLine([ok("2026-12-01T06:12:00Z")], "", now), utc);
  });

  test("future timestamp (clock skew) is clamped to now", () => {
    const now = Date.parse("2026-12-01T16:16:00Z");
    const res = formatSyncLine([ok("2026-12-01T16:30:00Z")], "UTC", now);
    assert.equal(res.kind, "ok");
    assert.equal(res.text, "Synced");
    assert.equal(res.time?.label, "4:16 PM");
    assert.equal(res.time?.datetime, "2026-12-01T16:16:00.000Z");
  });

  test("sync just after local midnight in a non-UTC zone is today", () => {
    // PST is UTC-8, so 08:05Z is 12:05 AM Dec 1 in America/Los_Angeles.
    const now = Date.parse("2026-12-01T20:00:00Z"); // noon Dec 1 in LA
    const res = formatSyncLine([ok("2026-12-01T08:05:00Z")], "America/Los_Angeles", now);
    assert.equal(res.kind, "ok");
    assert.equal(res.text, "Synced");
    assert.equal(res.time?.label, "12:05 AM");
  });

  test("exactly 24h elapsed is still within the day window", () => {
    const now = Date.parse("2026-12-01T10:00:00Z");
    const res = formatSyncLine([ok("2026-11-30T10:00:00Z")], "UTC", now);
    assert.equal(res.kind, "ok");
    assert.equal(res.text, "Synced yesterday");
    assert.equal(res.time?.label, "10:00 AM");
  });

  test("half-hour timezone (Asia/Kolkata)", () => {
    // 2026-12-01T06:12:00Z is 11:42 AM IST (UTC+5:30).
    const now = Date.parse("2026-12-01T16:16:00Z");
    const res = formatSyncLine([ok("2026-12-01T06:12:00Z")], "Asia/Kolkata", now);
    assert.equal(res.text, "Synced");
    assert.equal(res.time?.label, "11:42 AM");
    assert.match(res.time?.title ?? "", /^Tuesday 1 December 2026, 11:42 AM /);
  });

  test("mixed needs_reauth and error counts as needing attention", () => {
    const now = Date.parse("2026-12-01T16:16:00Z");
    const res = formatSyncLine([
      { status: "needs_reauth", last_synced_at: "2026-12-01T06:12:00Z" },
      { status: "error", last_synced_at: "2026-12-01T06:12:00Z" },
    ], "UTC", now);
    assert.deepEqual(res, { kind: "warn", text: "2 connections need attention" });
  });
});

describe("SyncStatus markup", () => {
  test("wraps text and <time> in a single span so .ms flex gap only separates the square", () => {
    const now = Date.parse("2026-12-01T16:16:00Z");
    const html = String(SyncStatus({ conns: [ok("2026-12-01T06:12:00Z")], timezone: "UTC", now }));
    assert.match(html, /class="ms ms-ok"/);
    assert.match(html, /<span>Synced <time datetime="2026-12-01T06:12:00\.000Z" title="Tuesday 1 December 2026, 6:12 AM UTC">6:12 AM<\/time><\/span>/);
  });

  test("applies optional className on mast-st", () => {
    const now = Date.parse("2026-12-01T16:16:00Z");
    const html = String(SyncStatus({ conns: [ok("2026-12-01T06:12:00Z")], timezone: "UTC", now, className: "only-desktop" }));
    assert.match(html, /class="mast-st only-desktop"/);
  });
});

describe("isLongSync", () => {
  test("keeps short states inline on phone and moves long or sandbox states to sync-row", () => {
    const now = Date.parse("2026-12-01T16:16:00Z");
    const shortStates = [
      formatSyncLine([ok("2026-12-01T06:12:00Z")], "UTC", now),
      formatSyncLine([{ status: "ok", last_synced_at: null, syncing: true }], "UTC", now),
      formatSyncLine([], "UTC", now),
      formatSyncLine([ok(null)], "UTC", now),
      formatSyncLine([ok("2026-11-26T14:00:00Z")], "UTC", now),
    ];
    for (const line of shortStates) {
      assert.equal(isLongSync(line, false), false, `expected short without sandbox: ${line.text}`);
      assert.equal(isLongSync(line, true), true, `expected long with sandbox: ${line.text}`);
    }

    const longStates = [
      formatSyncLine([ok("2026-11-30T21:40:00Z")], "UTC", now),
      formatSyncLine([{ status: "needs_reauth", last_synced_at: "2026-12-01T06:12:00Z" }], "UTC", now),
      formatSyncLine([
        { status: "error", last_synced_at: "2026-12-01T06:12:00Z" },
        { status: "error", last_synced_at: "2026-12-01T06:12:00Z" },
      ], "UTC", now),
    ];
    for (const line of longStates) {
      assert.equal(isLongSync(line, false), true, `expected long: ${line.text}`);
    }
  });
});
