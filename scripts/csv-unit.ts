// Quick checks for the CSV parser/mapper: `npx tsx scripts/csv-unit.ts`
import assert from "node:assert/strict";
import { parseCsv, decodeBytes, CsvError } from "../lib/csv/parse";
import { parseAmount, parseDate, dateCandidates, analyzeDateColumn } from "../lib/csv/map";
import { mapCategory } from "../lib/csv/categorize";
import { withExternalIds } from "../lib/csv/ids";
import type { NormRow } from "../lib/csv/map";

let n = 0;
const t = (name: string, f: () => void) => { f(); n++; console.log("ok  ", name); };

t("quotes + embedded comma/newline", () => assert.deepEqual(parseCsv('a,b\n"x, y","line1\nline2"\n').rows, [["a", "b"], ["x, y", "line1\nline2"]]));
t('escaped ""', () => assert.deepEqual(parseCsv('a\n"he said ""hi"""').rows, [["a"], ['he said "hi"']]));
t("BOM", () => assert.deepEqual(parseCsv("﻿Date,Amt\n1,2").rows[0], ["Date", "Amt"]));
t("CRLF and lone CR", () => { assert.equal(parseCsv("a,b\r\n1,2\r\n3,4\r\n").rows.length, 3); assert.equal(parseCsv("a,b\r1,2").rows.length, 2); });
t("blank lines skipped, ragged rows kept", () => assert.deepEqual(parseCsv("a,b\n\n1\n,\n").rows, [["a", "b"], ["1"], ["", ""]]));
t("semicolon / tab detection", () => { assert.equal(parseCsv("a;b;c\n1;2;3").delimiter, ";"); assert.equal(parseCsv("a\tb\n1\t2").delimiter, "\t"); });
t("no trailing newline", () => assert.deepEqual(parseCsv("a,b\n1,2").rows[1], ["1", "2"]));
t("unterminated quote throws", () => assert.throws(() => parseCsv('a\n"oops'), CsvError));
t("row limit", () => assert.throws(() => parseCsv("a\n1\n2\n3", { maxRows: 3 }), CsvError));
t("utf-16le BOM", () => assert.equal(decodeBytes(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("a,b", "utf16le")])), "a,b"));
t("windows-1252 fallback", () => assert.equal(decodeBytes(Uint8Array.from([0x43, 0x61, 0x66, 0xe9])), "Café"));

const amt: [string, number | null][] = [
  ["1,234.56", 1234.56], ["$1,234.56", 1234.56], ["(12.34)", -12.34], ["-12.34", -12.34], ["12.34-", -12.34], ["$(1,000.00)", -1000],
  ["€ 1.234,56", 1234.56], ["12,34", 12.34], ["1,234", 1234], ["1.234.567,89", 1234567.89], ["USD 5.00", 5], ["12.34 CR", 12.34], ["12.34 DR", -12.34],
  ["+7", 7], ["", null], ["abc", null], ["1,2,3", null], ["−5.5", -5.5], ["1 234,50", 1234.5], ["0.5", 0.5], [".5", 0.5],
];
for (const [s, v] of amt) t(`amount ${JSON.stringify(s)}`, () => assert.equal(parseAmount(s), v));

t("dates iso", () => assert.equal(parseDate("2026-01-05", "ymd"), "2026-01-05"));
t("dates mdy/dmy", () => { assert.equal(parseDate("01/05/2026", "mdy"), "2026-01-05"); assert.equal(parseDate("01/05/2026", "dmy"), "2026-05-01"); });
t("2-digit year, invalid", () => { assert.equal(parseDate("1/5/26", "mdy"), "2026-01-05"); assert.equal(parseDate("31/02/2026", "dmy"), null); assert.equal(parseDate("13/01/2026", "mdy"), null); });
t("named + times", () => {
  assert.equal(parseDate("Jan 5, 2026", "named"), "2026-01-05");
  assert.equal(parseDate("05-Jan-2026", "named"), "2026-01-05");
  assert.equal(parseDate("2026-01-05 14:22:01", "ymd"), "2026-01-05");
  assert.equal(parseDate("1/5/2026 2:22 PM", "mdy"), "2026-01-05");
});
t("ambiguity detection", () => {
  assert.deepEqual(analyzeDateColumn(["01/02/2026", "03/04/2026"]).formats.sort(), ["dmy", "mdy"]);
  assert.deepEqual(analyzeDateColumn(["01/02/2026", "25/04/2026"]).formats, ["dmy"]);
  assert.deepEqual(analyzeDateColumn(["01/02/2026", "04/25/2026"]).formats, ["mdy"]);
  assert.deepEqual(dateCandidates("2026-01-02"), ["ymd"]);
});
t("categories", () => {
  assert.equal(mapCategory("Food & Dining", -5).category, "FOOD_AND_DRINK");
  assert.equal(mapCategory("Gas & Electric", -5).category, "RENT_AND_UTILITIES");
  assert.equal(mapCategory("Gas", -5).category, "TRANSPORTATION");
  assert.equal(mapCategory("Paycheck", 5).category, "INCOME");
  assert.deepEqual(mapCategory("Credit Card Payment", -5), { category: "LOAN_PAYMENTS", transfer: true });
  assert.equal(mapCategory("Transfer", 5).category, "TRANSFER_IN");
  assert.equal(mapCategory("Weird Stuff", -5).category, null);
  assert.equal(mapCategory("FOOD_AND_DRINK", -5).category, "FOOD_AND_DRINK");
});
t("occurrence-index ids", () => {
  const r = (description: string): NormRow => ({ line: 1, date: "2026-01-03", amount: -4.5, description, category: null, isTransfer: false, categoryText: null, balance: null });
  const a = withExternalIds([r("COFFEE"), r("coffee  "), r("TEA")]);
  assert.notEqual(a[0].externalId, a[1].externalId);
  const b = withExternalIds([r("TEA"), r("COFFEE"), r("COFFEE")]);
  assert.equal(b[1].externalId, a[0].externalId);
  assert.equal(b[2].externalId, a[1].externalId);
  assert.equal(b[0].externalId, a[2].externalId);
});
console.log(`${n} checks passed`);
