import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { getOwner, ownerExists } from "@/lib/owner";
import { all, sql } from "@/lib/db";
import { rememberOrigin } from "@/lib/settings";
import { providerConfig } from "@/lib/providers";
import { plaidProvider } from "@/lib/providers/plaid";
import { NavLinks } from "@/components/client";
import { SyncStatus } from "@/components/ui";
import { Logo } from "@/components/icons";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const owner = await getOwner();
  if (!owner) redirect((await ownerExists()) ? "/login" : "/setup");
  // Remember the public origin (webhook URLs, cron fan-out) for code that runs without a request.
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host");
  if (host) await rememberOrigin(`${h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https")}://${host}`).catch(() => undefined);
  const [conns, plaid] = await Promise.all([
    all<{ status: string; last_synced_at: string | null; syncing: number }>(sql`select status, last_synced_at, coalesce(sync_lease_until > ${Date.now()}, 0) as syncing from fin_connections where status <> 'disconnected'`),
    providerConfig(plaidProvider),
  ]);
  return (
    <>
      <a className="skip" href="#main">Skip to content</a>
      <div className="app">
        <aside className="sidebar">
          <a className="brand" href="/"><Logo /><span>OpenBursar</span></a>
          <nav className="nav" aria-label="Primary"><NavLinks variant="side" /></nav>
          <div className="sidebar-foot">
            <SyncStatus conns={conns.map((c) => ({ status: String(c.status), last_synced_at: c.last_synced_at, syncing: !!c.syncing }))} />
            {plaid.config ? (
              <span><span className={`badge ${plaid.config.env === "sandbox" ? "badge-warn" : "badge-outline"}`}>Plaid {plaid.config.env === "sandbox" ? "Sandbox" : "Production"}</span></span>
            ) : null}
          </div>
        </aside>
        <main className="main" id="main">{children}</main>
        <nav className="tabbar" aria-label="Primary"><NavLinks variant="tab" /></nav>
      </div>
    </>
  );
}
