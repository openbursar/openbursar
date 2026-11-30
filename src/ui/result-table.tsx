// Generic table for saved-query results (dashboard cards and the Test output). Formatting goes through lib/format.ts.
import { money, plainDate } from "@/lib/format";

const MONEY_COL = /amount|spent|value|balance|total/i;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function cell(col: string, v: unknown, currency: string) {
  if (v == null) return { text: "—", num: false };
  if (typeof v === "number") return MONEY_COL.test(col) ? { text: money(v, { currency }), num: true, title: String(v) } : { text: v.toLocaleString("en-US", { maximumFractionDigits: 6 }), num: true, title: String(v) };
  if (typeof v === "string" && ISO_DATE.test(v)) return { text: plainDate(v), num: false, title: v };
  if (v instanceof Date) return { text: plainDate(v.toISOString()), num: false };
  if (typeof v === "object") return { text: JSON.stringify(v), num: false };
  return { text: String(v), num: false };
}

export function ResultTable({ rows, currency, caption }: { rows: Record<string, unknown>[]; currency: string; caption?: string }) {
  if (!rows.length) return <p className="help" style={{ padding: "12px 16px" }}>No rows.</p>;
  const cols = Object.keys(rows[0]);
  return (
    <div className="table-wrap">
      <table className="tbl">
        {caption ? <caption className="sr-only">{caption}</caption> : null}
        <thead><tr>{cols.map((c) => <th key={c} scope="col" className={typeof rows[0][c] === "number" ? "r" : undefined}>{c.replace(/_/g, " ")}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {cols.map((c) => {
                const x = cell(c, r[c], currency);
                return <td key={c} className={x.num ? "r num" : undefined} title={x.title}>{x.text}</td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
