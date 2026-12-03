// The signed-in app frame: masthead, nav row, phone tab bar, sync status. Wraps the pages that were the (app) route group.
import type { Child } from "hono/jsx";
import { all, sql } from "@/lib/db";
import { prefs, rememberOrigin } from "@/lib/settings";
import { providerConfig } from "@/lib/providers";
import { plaidProvider } from "@/lib/providers/plaid";
import { requestOrigin } from "@/lib/owner";
import { countUnreviewed } from "@/lib/transactions";
import { listAccounts } from "@/lib/queries";
import { Rail, type RailAccount } from "../ui/rail";
import { setupChecklistProgress } from "../ui/setup";
import { formatSetupReminder, formatSyncLine, formatSyncLines, isLongSync, NavLinks, SyncStatus } from "../ui/ui";
import type { C } from "./ctx";

export async function AppShell({ c, wide = false, children }: { c: C; wide?: boolean; children?: Child }) {
  // Remember the public origin (webhook URLs, cron fan-out) for code that runs without a request.
  await rememberOrigin(requestOrigin(c.req.raw)).catch(() => undefined);
  const [conns, plaid, p, unreviewed, railData] = await Promise.all([
    all<{ status: string; last_synced_at: string | null; syncing: number }>(sql`select status, last_synced_at, coalesce(sync_lease_until > ${Date.now()}, 0) as syncing from fin_connections where status <> 'disconnected'`),
    providerConfig(plaidProvider),
    prefs(),
    countUnreviewed(),
    // the rail: the same helper (and totals.net_worth) Overview shows, read on every page, not cached.
    // If it fails the page still renders (without the accounts block) so Settings stays reachable.
    listAccounts().catch((e) => { console.error("rail: listAccounts failed", e); return null; }),
  ]);
  const accounts = railData?.accounts ?? [];
  const netWorth = railData?.totals.net_worth ?? 0;
  const counts = conns.length > 0 && unreviewed > 0 ? { "/transactions": unreviewed } : undefined;
  const path = c.req.path;
  const syncConns = conns.map((c) => ({ status: String(c.status), last_synced_at: c.last_synced_at, syncing: !!c.syncing }));
  const sandbox = plaid.config?.env === "sandbox";
  const setupLine = conns.length === 0
    ? await setupChecklistProgress(true).then(({ done, total }) => formatSetupReminder(done, total))
    : null;
  const syncLine = setupLine ?? formatSyncLine(syncConns, p.timezone);
  const syncExtra = setupLine ? undefined : formatSyncLines(syncConns, p.timezone)[1];
  const longSync = isLongSync(syncLine, sandbox);
  const wrapClass = wide ? "wrap w-wide" : "wrap";
  return (
    <>
      <a className="skip" href="#main">Skip to content</a>
      <div className="desk">
      <Rail
        path={path}
        currentAccount={path === "/transactions" ? c.req.query("account") : undefined}
        accounts={accounts as RailAccount[]}
        netWorth={netWorth}
        currency={p.baseCurrency}
        counts={counts}
        conns={syncConns}
        sandbox={sandbox}
        timezone={p.timezone}
        syncLine={syncLine}
        syncExtra={syncExtra}
        setupLine={setupLine}
      />
      <div className="desk-col">
      <header className="mast">
        <div className={wrapClass}>
          <div className="mast-top">
            <a className="word" href="/"><span className="word-b" aria-hidden="true">B</span><span className="word-t">OpenBursar</span></a>
            <SyncStatus
              conns={syncConns}
              sandbox={sandbox}
              timezone={p.timezone}
              line={syncLine}
              extra={syncExtra}
              className={longSync ? "only-desktop" : undefined}
            />
          </div>
          <div className="dbl" />
          <nav className="nav" aria-label="Primary"><NavLinks variant="row" path={path} counts={counts} /></nav>
          {longSync ? (
            <div className="sync-row only-phone">
              <SyncStatus conns={syncConns} sandbox={sandbox} timezone={p.timezone} line={syncLine} />
            </div>
          ) : null}
        </div>
      </header>
      <main className={wrapClass} id="main">{children}</main>
      </div>
      </div>
      <nav className="tabs" aria-label="Primary (tabs)"><NavLinks variant="tab" path={path} counts={counts} /></nav>
    </>
  );
}
