// The Desk rail (spec-desk-frame §2): wordmark, navigation, accounts ledger, net worth and sync status.
// Shown at 1100px and up; below that the masthead (top bar) takes over. Server-rendered with the page.
import { mask, plainDate } from "@/lib/format";
import { Amount, NavLinks, SyncStatus, type ConnStatus, type SyncLine } from "./ui";

export type RailAccount = {
  account_id: unknown; name: unknown; mask: unknown; type: unknown; currency: unknown;
  net_worth_contribution: unknown; hidden: boolean; in_base_currency: boolean; connection_status: unknown; last_synced_at: unknown;
};

/** Same grouping Overview used for its Accounts section. */
export const ACCOUNT_GROUPS: [string, string[]][] = [
  ["Cash", ["depository"]],
  ["Credit cards", ["credit"]],
  ["Loans", ["loan"]],
  ["Investments", ["investment"]],
  ["Other", ["other"]],
];

export function Rail({
  path, currentAccount, accounts, netWorth, currency, counts, conns, sandbox, timezone, syncLine, syncExtra, setupLine,
}: {
  path: string;
  /** `?account=` on /transactions: that row is the current one. */
  currentAccount?: string;
  accounts: RailAccount[];
  /** `totals.net_worth` from listAccounts(), the figure Overview shows. */
  netWorth: number | null;
  currency: string;
  counts?: Record<string, number>;
  conns: ConnStatus[];
  sandbox?: boolean;
  timezone: string;
  syncLine: SyncLine;
  syncExtra?: SyncLine;
  setupLine: SyncLine | null;
}) {
  const visible = accounts.filter((a) => !a.hidden);
  return (
    <aside className="rail" aria-label="Sidebar">
      <div className="rail-in">
        <a className="word" href="/"><span className="word-b" aria-hidden="true">B</span><span className="word-t">OpenBursar</span></a>
        <nav className="rail-nav" aria-label="Primary"><NavLinks variant="rail" path={path} counts={counts} /></nav>
        {setupLine ? <div className="rail-setup"><SyncStatus conns={conns} sandbox={sandbox} timezone={timezone} line={setupLine} /></div> : null}
        {visible.length ? (
        <div className="rail-accts">
          <div className="rail-lab"><span className="lab">Accounts</span><a className="rail-manage" href="/settings">Manage</a></div>
          {ACCOUNT_GROUPS.map(([label, types]) => {
            const list = visible.filter((a) => types.includes(String(a.type)));
            if (!list.length) return null;
            const sub = list.filter((a) => a.in_base_currency).reduce((t, a) => t + Number(a.net_worth_contribution), 0);
            return (
              <div key={label} className="rail-group">
                <div className="rail-gh"><span className="lab">{label}</span><span className="rail-sub"><Amount value={sub} currency={currency} /></span></div>
                <ul>
                  {list.map((a) => {
                    const id = String(a.account_id);
                    const stale = a.connection_status === "needs_reauth" || a.connection_status === "error";
                    const current = path === "/transactions" && currentAccount === id;
                    const foreign = !a.in_base_currency && a.currency ? String(a.currency) : null;
                    return (
                      <li key={id}>
                        <a href={`/transactions?account=${encodeURIComponent(id)}`} className={current ? "is-on" : undefined} aria-current={current ? "true" : undefined}>
                          <span className="rail-an">
                            <span className="rail-name">{String(a.name)}{foreign ? <span className="rail-cur"> {foreign}</span> : null}{a.mask ? <span className="sr-only"> {mask(a.mask as string)}</span> : null}</span>
                            {stale ? <span className="rail-asof">{a.last_synced_at ? `As of ${plainDate(String(a.last_synced_at))}` : "Reconnect needed"}</span> : null}
                          </span>
                          <span className={`rail-amt${stale ? " is-stale" : ""}`}>
                            <Amount value={Number(a.net_worth_contribution)} currency={String(a.currency ?? currency)} />
                          </span>
                        </a>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
        </div>
        ) : null}
        {visible.length ? <div className="rail-nw"><span className="lab">Net worth</span><span className="rail-fig"><Amount value={netWorth} currency={currency} /></span></div> : null}
        {!setupLine ? <div className="rail-sync"><SyncStatus conns={conns} sandbox={sandbox} timezone={timezone} line={syncLine} extra={syncExtra} /></div> : null}
      </div>
    </aside>
  );
}
