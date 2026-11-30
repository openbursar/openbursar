// The signed-in app frame: sidebar, tab bar, sync status. Wraps the pages that were the (app) route group.
import type { Child } from "hono/jsx";
import { all, sql } from "@/lib/db";
import { rememberOrigin } from "@/lib/settings";
import { providerConfig } from "@/lib/providers";
import { plaidProvider } from "@/lib/providers/plaid";
import { requestOrigin } from "@/lib/owner";
import { NavLinks, SyncStatus } from "../ui/ui";
import { Logo } from "../ui/icons";
import type { C } from "./ctx";

export async function AppShell({ c, children }: { c: C; children?: Child }) {
  // Remember the public origin (webhook URLs, cron fan-out) for code that runs without a request.
  await rememberOrigin(requestOrigin(c.req.raw)).catch(() => undefined);
  const [conns, plaid] = await Promise.all([
    all<{ status: string; last_synced_at: string | null; syncing: number }>(sql`select status, last_synced_at, coalesce(sync_lease_until > ${Date.now()}, 0) as syncing from fin_connections where status <> 'disconnected'`),
    providerConfig(plaidProvider),
  ]);
  const path = c.req.path;
  return (
    <>
      <a className="skip" href="#main">Skip to content</a>
      <div className="app">
        <aside className="sidebar">
          <a className="brand" href="/"><Logo /><span>OpenBursar</span></a>
          <nav className="nav" aria-label="Primary"><NavLinks variant="side" path={path} /></nav>
          <div className="sidebar-foot">
            <SyncStatus conns={conns.map((c) => ({ status: String(c.status), last_synced_at: c.last_synced_at, syncing: !!c.syncing }))} />
            {plaid.config ? (
              <span><span className={`badge ${plaid.config.env === "sandbox" ? "badge-warn" : "badge-outline"}`}>Plaid {plaid.config.env === "sandbox" ? "Sandbox" : "Production"}</span></span>
            ) : null}
          </div>
        </aside>
        <main className="main" id="main">{children}</main>
        <nav className="tabbar" aria-label="Primary"><NavLinks variant="tab" path={path} /></nav>
      </div>
    </>
  );
}
