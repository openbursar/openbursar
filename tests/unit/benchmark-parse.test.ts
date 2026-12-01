// parseFredCsv: pure parsing of the FRED SP500 CSV.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fredUrl, parseFredCsv } from "../../lib/benchmark";

const TODAY = "2026-12-01";

test("parser: a good file parses to sorted points", () => {
  const r = parseFredCsv("observation_date,SP500\n2026-11-25,6000.5\n2026-11-24,5990\n2026-11-26,6010.25\n", { today: TODAY });
  assert.deepEqual(r.points, [{ date: "2026-11-24", value: 5990 }, { date: "2026-11-25", value: 6000.5 }, { date: "2026-11-26", value: 6010.25 }]);
  assert.equal(r.missing, 0);
  assert.equal(r.rejected, 0);
});

test("parser: the legacy DATE header, CRLF, a BOM and blank lines are accepted", () => {
  const r = parseFredCsv("﻿DATE,SP500\r\n\r\n2026-11-24,5990\r\n\r\n", { today: TODAY });
  assert.deepEqual(r.points, [{ date: "2026-11-24", value: 5990 }]);
});

test("parser: '.' rows (missing days) are skipped and counted separately", () => {
  const r = parseFredCsv("observation_date,SP500\n2026-11-26,.\n2026-11-27,6020\n", { today: TODAY });
  assert.deepEqual(r.points, [{ date: "2026-11-27", value: 6020 }]);
  assert.equal(r.missing, 1);
  assert.equal(r.rejected, 0);
});

test("parser: garbage values and dates are skipped and counted", () => {
  const csv = [
    "observation_date,SP500",
    "2026-11-20,6000",
    "2026-11-21,abc",       // non-numeric
    "2026-11-22,NaN",       // not finite
    "2026-11-23,Infinity",  // not finite
    "2026-11-24,0",         // <= 0
    "2026-11-25,-5",        // <= 0
    "2026-11-26,1e3",       // exponent form is not accepted
    "2026-02-30,6000",      // invalid calendar date
    "not-a-date,6000",
    "1949-12-31,100",       // before 1950-01-01
    "2026-12-03,6000",      // after today + 1
    "2026-11-27,6001,extra", // wrong column count
    "2026-12-02,6100",      // today + 1 is allowed
  ].join("\n");
  const r = parseFredCsv(csv, { today: TODAY });
  assert.deepEqual(r.points, [{ date: "2026-11-20", value: 6000 }, { date: "2026-12-02", value: 6100 }]);
  assert.equal(r.rejected, 11);
  assert.equal(r.missing, 0);
});

test("parser: a wrong header is an error", () => {
  assert.throws(() => parseFredCsv("date,price\n2026-11-24,5990\n", { today: TODAY }), /header/);
  assert.throws(() => parseFredCsv("observation_date,NASDAQCOM\n2026-11-24,5990\n", { today: TODAY }), /header/);
  assert.throws(() => parseFredCsv("<html>nope</html>", { today: TODAY }), /header/);
});

test("parser: an empty file, or a file with zero valid rows, is an error", () => {
  assert.throws(() => parseFredCsv("", { today: TODAY }));
  assert.throws(() => parseFredCsv("observation_date,SP500\n", { today: TODAY }), /no valid rows/);
  assert.throws(() => parseFredCsv("observation_date,SP500\n2026-11-24,.\n2026-11-25,abc\n", { today: TODAY }), /no valid rows/);
});

test("url: built from constants; cosd only when it is a valid date", () => {
  assert.equal(fredUrl(), "https://fred.stlouisfed.org/graph/fredgraph.csv?id=SP500");
  assert.equal(fredUrl("2026-11-01"), "https://fred.stlouisfed.org/graph/fredgraph.csv?id=SP500&cosd=2026-11-01");
  assert.throws(() => fredUrl("2026-11-01&x=1"));
  assert.throws(() => fredUrl("evil.example/"));
});

test("parser: duplicate dates keep the last row", () => {
  const r = parseFredCsv("observation_date,SP500\n2026-11-24,5990\n2026-11-25,6000\n2026-11-24,5995.5\n", { today: TODAY });
  assert.deepEqual(r.points, [{ date: "2026-11-24", value: 5995.5 }, { date: "2026-11-25", value: 6000 }]);
});

test("parser: a numeric overflow is rejected", () => {
  const r = parseFredCsv(`observation_date,SP500\n2026-11-24,${"9".repeat(400)}\n2026-11-25,6000\n`, { today: TODAY });
  assert.deepEqual(r.points, [{ date: "2026-11-25", value: 6000 }]);
  assert.equal(r.rejected, 1);
});

test("parser: Feb 29 is valid only in a leap year; impossible month/day dates are rejected", () => {
  const csv = "observation_date,SP500\n2024-02-29,100\n2023-02-29,101\n2100-02-29,102\n2000-02-29,103\n2026-13-01,104\n2026-04-31,105\n2026-00-10,106\n2026-01-00,107\n";
  const r = parseFredCsv(csv, { today: "2026-12-01" });
  assert.deepEqual(r.points.map((p) => p.date), ["2000-02-29", "2024-02-29"]);
  assert.equal(r.rejected, 6);
});

test("parser: allowEmpty returns zero points for a header-only file but still throws on rejected rows", () => {
  assert.deepEqual(parseFredCsv("observation_date,SP500\n", { today: TODAY, allowEmpty: true }).points, []);
  assert.deepEqual(parseFredCsv("observation_date,SP500\n2026-11-24,.\n", { today: TODAY, allowEmpty: true }).points, []);
  assert.throws(() => parseFredCsv("observation_date,SP500\n2026-11-24,abc\n", { today: TODAY, allowEmpty: true }), /no valid rows/);
});
