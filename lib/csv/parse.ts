// A small, dependency-free CSV tokenizer (RFC 4180 plus the usual real-world mess).
// Handles: quoted fields, "" escapes, embedded commas/newlines in quotes, CRLF / LF / CR line ends,
// a UTF-8/UTF-16 BOM, comma / semicolon / tab / pipe delimiters, blank lines, ragged rows.
// Pure and synchronous so it can run on the server (authoritative) and in tests.

export const MAX_ROWS = 50_000;
export const MAX_BYTES = 5 * 1024 * 1024;

export class CsvError extends Error {}

export type ParsedCsv = { rows: string[][]; delimiter: string };

/** Decode file bytes: honours UTF-8/UTF-16 BOMs, falls back to Windows-1252 when the bytes aren't valid UTF-8. */
export function decodeBytes(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/** Pick the delimiter that yields the most consistent column count over the first lines. */
export function detectDelimiter(text: string): string {
  let best = ",", bestScore = -1;
  for (const d of [",", ";", "\t", "|"]) {
    const counts = firstLineCounts(text, d, 12);
    if (!counts.length || counts[0] < 2) continue;
    const consistent = counts.filter((c) => c === counts[0]).length;
    const score = consistent * 1000 + counts[0];
    if (score > bestScore) { best = d; bestScore = score; }
  }
  return best;
}

function firstLineCounts(text: string, d: string, maxLines: number): number[] {
  const counts: number[] = [];
  let inQ = false, n = 1, any = false;
  for (let i = 0; i < text.length && counts.length < maxLines; i++) {
    const ch = text[i];
    if (ch === '"') { inQ = !inQ; any = true; }
    else if (!inQ && ch === d) { n++; any = true; }
    else if (!inQ && (ch === "\n" || ch === "\r")) {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      if (any) counts.push(n);
      n = 1; any = false;
    } else any = true;
  }
  if (any && counts.length < maxLines) counts.push(n);
  return counts;
}

export function parseCsv(input: string, opts: { delimiter?: string; maxRows?: number } = {}): ParsedCsv {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  if (text.includes("\0")) throw new CsvError("This doesn't look like a text CSV file (it contains binary data).");
  const delimiter = opts.delimiter ?? detectDelimiter(text);
  const maxRows = opts.maxRows ?? MAX_ROWS + 1; // +1 for the header row
  const rows: string[][] = [];
  let row: string[] = [], field = "", inQ = false, fieldStarted = false;

  const endField = () => { row.push(field); field = ""; fieldStarted = false; };
  const endRow = () => {
    endField();
    // Skip blank lines (a single empty field); keep rows that have any content.
    if (!(row.length === 1 && row[0].trim() === "")) {
      if (rows.length >= maxRows) throw new CsvError(`Too many rows (the limit is ${(maxRows - 1).toLocaleString("en-US")}).`);
      rows.push(row);
    }
    row = [];
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false;
      } else field += ch;
    } else if (ch === '"' && !fieldStarted) {
      inQ = true; fieldStarted = true; // a quote only opens a quoted field at the start of a field
    } else if (ch === delimiter) {
      endField();
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      endRow();
    } else {
      field += ch; fieldStarted = true;
    }
  }
  if (inQ) throw new CsvError("A quoted field is never closed. Check for a stray double quote in the file.");
  if (fieldStarted || field !== "" || row.length) endRow();
  return { rows, delimiter };
}
