import Link from "next/link";
import { db } from "@/lib/db";
import { prefs } from "@/lib/settings";
import { PageHead } from "@/components/ui";
import { CsvImport, type ExistingCsvAccount } from "@/components/csv-import";

export const metadata = { title: "Import CSV" };

export default async function ImportPage() {
  const [p, rows] = await Promise.all([
    prefs(),
    db()`select c.id, c.institution_name, c.cursor, a.currency, a.type, a.subtype
         from fin.connections c left join fin.accounts a on a.connection_id = c.id
         where c.provider = 'csv' and c.status <> 'disconnected' and c.cursor is not null order by c.created_at`,
  ]);
  const existing: ExistingCsvAccount[] = rows.map((r) => ({
    id: String(r.id), name: String(r.institution_name ?? "CSV account"), kind: String(r.subtype ?? r.type ?? "other"),
    currency: String(r.currency ?? p.baseCurrency), lastImport: (r.cursor as { lastImport?: { at?: string } } | null)?.lastImport?.at ?? null,
  }));
  return (
    <div className="narrow-col" style={{ maxWidth: 960 }}>
      <PageHead title="Import CSV" subtitle={<>Bring in history or accounts no bank connection covers. <Link className="card-link" href="/settings#sources">Back to settings</Link></>} />
      <CsvImport existing={existing} baseCurrency={p.baseCurrency} />
    </div>
  );
}
