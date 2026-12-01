// The signed-in app frame: masthead, nav row, phone tab bar, sync status. Wraps the pages that were the (app) route group.
import type { Child } from "hono/jsx";
import { all, sql } from "@/lib/db";
import { prefs, rememberOrigin } from "@/lib/settings";
import { providerConfig } from "@/lib/providers";
import { plaidProvider } from "@/lib/providers/plaid";
import { requestOrigin } from "@/lib/owner";
import { NavLinks, SyncStatus } from "../ui/ui";
import type { C } from "./ctx";

export async function AppShell({ c, children }: { c: C; children?: Child }) {
  // Remember the public origin (webhook URLs, cron fan-out) for code that runs without a request.
  await rememberOrigin(requestOrigin(c.req.raw)).catch(() => undefined);
  const [conns, plaid, p] = await Promise.all([
    all<{ status: string; last_synced_at: string | null; syncing: number }>(sql`select status, last_synced_at, coalesce(sync_lease_until > ${Date.now()}, 0) as syncing from fin_connections where status <> 'disconnected'`),
    providerConfig(plaidProvider),
    prefs(),
  ]);
  const path = c.req.path;
  return (
    <>
      <a className="skip" href="#main">Skip to content</a>
      <header className="mast">
        <div className="wrap">
          <div className="mast-top">
            <a className="word" href="/"><span className="word-b" aria-hidden="true">B</span>OpenBursar</a>
            <SyncStatus
              conns={conns.map((c) => ({ status: String(c.status), last_synced_at: c.last_synced_at, syncing: !!c.syncing }))}
              sandbox={plaid.config?.env === "sandbox"}
              timezone={p.timezone}
            />
          </div>
          <div className="dbl" />
          <nav className="nav" aria-label="Primary"><NavLinks variant="row" path={path} /></nav>
        </div>
      </header>
      <main className="wrap" id="main">{children}</main>
      <nav className="tabs" aria-label="Primary (tabs)"><NavLinks variant="tab" path={path} /></nav>
    </>
  );
}
