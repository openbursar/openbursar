import { redirect } from "next/navigation";
import { getOwner } from "@/lib/supabase/server";
import { ownerCount } from "@/lib/setup";
import { db } from "@/lib/db";
import { providerConfig } from "@/lib/providers";
import { plaidProvider } from "@/lib/providers/plaid";
import { NavLinks } from "@/components/client";
import { SyncStatus } from "@/components/ui";
import { Logo } from "@/components/icons";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const owner = await getOwner();
  if (!owner) redirect((await ownerCount()) === 0 ? "/setup" : "/login");
  const [conns, plaid] = await Promise.all([
    db()`select status, last_synced_at, coalesce(sync_lease_until > now(), false) as syncing from fin.connections where status <> 'disconnected'`,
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
            <SyncStatus conns={conns.map((c) => ({ status: String(c.status), last_synced_at: c.last_synced_at as Date | null, syncing: !!c.syncing }))} />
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
