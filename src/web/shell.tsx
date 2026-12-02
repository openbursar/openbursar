// The signed-in app frame: masthead, nav row, phone tab bar, sync status. Wraps the pages that were the (app) route group.
import type { Child } from "hono/jsx";
import { all, sql } from "@/lib/db";
import { listPasskeys } from "@/lib/auth/store";
import { prefs, rememberOrigin } from "@/lib/settings";
import { providerConfig } from "@/lib/providers";
import { plaidProvider } from "@/lib/providers/plaid";
import { authEnv, requestOrigin } from "@/lib/owner";
import { dataChecks } from "@/lib/setup";
import { countUnreviewed } from "@/lib/transactions";
import { formatSetupReminder, formatSyncLine, isLongSync, NavLinks, SyncStatus } from "../ui/ui";
import type { C } from "./ctx";

export async function AppShell({ c, wide = false, children }: { c: C; wide?: boolean; children?: Child }) {
  // Remember the public origin (webhook URLs, cron fan-out) for code that runs without a request.
  await rememberOrigin(requestOrigin(c.req.raw)).catch(() => undefined);
  const [conns, plaid, p, unreviewed] = await Promise.all([
    all<{ status: string; last_synced_at: string | null; syncing: number }>(sql`select status, last_synced_at, coalesce(sync_lease_until > ${Date.now()}, 0) as syncing from fin_connections where status <> 'disconnected'`),
    providerConfig(plaidProvider),
    prefs(),
    countUnreviewed(),
  ]);
  const counts = conns.length > 0 && unreviewed > 0 ? { "/transactions": unreviewed } : undefined;
  const path = c.req.path;
  const syncConns = conns.map((c) => ({ status: String(c.status), last_synced_at: c.last_synced_at, syncing: !!c.syncing }));
  const sandbox = plaid.config?.env === "sandbox";
  const setupLine = conns.length === 0
    ? await Promise.all([
        listPasskeys(authEnv().DB).catch(() => []),
        dataChecks(),
      ]).then(([passkeys, data]) =>
        formatSetupReminder({
          hasConnection: false,
          hasPasskey: passkeys.length > 0,
          hasDataSource: data.configured.length > 0,
          hasMcp: !!data.mcp,
        }),
      )
    : null;
  const syncLine = setupLine ?? formatSyncLine(syncConns, p.timezone);
  const longSync = isLongSync(syncLine, sandbox);
  const wrapClass = wide ? "wrap w-wide" : "wrap";
  return (
    <>
      <a className="skip" href="#main">Skip to content</a>
      <header className="mast">
        <div className={wrapClass}>
          <div className="mast-top">
            <a className="word" href="/"><span className="word-b" aria-hidden="true">B</span>OpenBursar</a>
            <SyncStatus
              conns={syncConns}
              sandbox={sandbox}
              timezone={p.timezone}
              line={syncLine}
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
      <nav className="tabs" aria-label="Primary (tabs)"><NavLinks variant="tab" path={path} counts={counts} /></nav>
    </>
  );
}
