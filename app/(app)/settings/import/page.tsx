import Link from "next/link";
import { all, sql } from "@/lib/db";
import { prefs } from "@/lib/settings";
import { PageHead } from "@/components/ui";
import { CsvImport, type ExistingCsvAccount } from "@/components/csv-import";

export const metadata = { title: "Import CSV" };

export default async function ImportPage() {
  const [p, rows] = await Promise.all([
    prefs(),
    all(sql`select c.id, c.institution_name, c.cursor, a.currency, a.type, a.subtype
         from fin_connections c left join fin_accounts a on a.connection_id = c.id
         where c.provider = 'csv' and c.status <> 'disconnected' and c.cursor is not null order by c.created_at`),
  ]);
  const existing: ExistingCsvAccount[] = rows.map((r) => ({
    id: String(r.id), name: String(r.institution_name ?? "CSV account"), kind: String(r.subtype ?? r.type ?? "other"),
    currency: String(r.currency ?? p.baseCurrency), lastImport: (r.cursor ? (JSON.parse(String(r.cursor)) as { lastImport?: { at?: string } }) : null)?.lastImport?.at ?? null,
  }));
  return (
    <div className="narrow-col" style={{ maxWidth: 960 }}>
      <PageHead title="Import CSV" subtitle={<>Bring in history or accounts no bank connection covers. <Link className="card-link" href="/settings#sources">Back to settings</Link></>} />
      <CsvImport existing={existing} baseCurrency={p.baseCurrency} />
    </div>
  );
}
