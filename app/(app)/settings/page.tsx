import Link from "next/link";
import { cookies } from "next/headers";
import * as q from "@/lib/queries";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { getSetting, prefs } from "@/lib/settings";
import { getOwner, supabaseServer } from "@/lib/supabase/server";
import { dataChecks } from "@/lib/setup";
import { initials, mask, money, plainDate, relativeTime } from "@/lib/format";
import { addDemo, deleteQuery, deleteRule, removeConnection, revokeClient, savePrefs, setRuleEnabled, setTheme, signOut, syncConnectionNow, toggleAccountHidden } from "@/app/actions";
import { listRules } from "@/lib/rules";
import { listSavedQueries } from "@/lib/saved-queries";
import { categoryLabel } from "@/lib/categories";
import { AddRuleForm, ReapplyButton } from "@/components/rules-forms";
import { QueryForm, QueryTest } from "@/components/query-forms";
import { ActionButton, CopyField, MoreMenu, PlaidLinkButton, SyncPoller, ThemeSwitch } from "@/components/client";
import { PlaidKeysForm } from "@/components/setup-forms";
import { SimplefinConnect } from "@/components/simplefin-connect";
import { SnaptradeConnect } from "@/components/snaptrade-connect";
import { PageHead } from "@/components/ui";

export const metadata = { title: "Settings" };

const STATUS: Record<string, [string, string]> = {
  ok: ["status-dot ok", "Synced"], needs_reauth: ["status-dot warn", "Sign-in required"], error: ["status-dot warn", "Sync failing"],
};

export default async function SettingsPage() {
  const owner = (await getOwner())!;
  const [conns, { accounts }, data, p, lastCron, lastHook, theme, rules, queries] = await Promise.all([
    q.connections(), q.listAccounts({ includeHidden: true }), dataChecks(), prefs(),
    db()`select started_at, ok from fin.sync_runs where kind = 'cron' order by started_at desc limit 1`,
    db()`select started_at from fin.sync_runs where kind = 'webhook' order by started_at desc limit 1`,
    cookies().then((c) => c.get("theme")?.value),
    listRules(), listSavedQueries(),
  ]);
  const mcp = await getSetting<{ at: string }>("mcp_last_used");
  let grants: { client: { client_id?: string; id?: string; name?: string; client_name?: string; redirect_uris?: string[] }; granted_at: string }[] = [];
  let grantsError: string | null = null;
  try {
    const sb = await supabaseServer();
    const { data: g, error } = await sb.auth.oauth.listGrants();
    if (error) grantsError = error.message; else grants = (g ?? []) as typeof grants;
  } catch (e) { grantsError = (e as Error).message; }
  const syncing = data.conns.some((c) => c.syncing);
  const active = conns.filter((c) => c.status !== "disconnected");
  const hasDemo = active.some((c) => c.provider === "demo");

  return (
    <div className="narrow-col">
      <PageHead title="Settings" />
      <SyncPoller active={syncing} />
      <div className="stack">
        <section className="card card-flush" id="accounts">
          <div className="card-head card-head-row">
            <h2 className="card-title">Accounts</h2>
            <span className="row">
              {data.plaid.configured ? <PlaidLinkButton label="Connect account" className="btn btn-primary btn-sm" /> : <Link className="btn btn-primary btn-sm" href="/setup">Connect account</Link>}
            </span>
          </div>
          {active.length === 0 ? <p className="empty"><span className="muted">No connections yet.</span></p> : null}
          {active.map((c) => {
            const accts = accounts.filter((a) => a.connection_id === c.id);
            const isSyncing = data.conns.find((x) => x.id === c.id)?.syncing;
            const [dot, label] = isSyncing ? ["spinner", "Syncing…"] : STATUS[String(c.status)] ?? STATUS.ok;
            const name = String(c.institution_name ?? c.provider);
            return (
              <div key={String(c.id)}>
                <div className="conn-row">
                  <span className="mono-tile">{initials(name)}</span>
                  <span className="acct-main">
                    <span className="acct-name">{name}{c.provider === "demo" ? <span className="badge badge-neutral">Demo</span> : null}</span>
                    <span className="acct-sub">{accts.length} {accts.length === 1 ? "account" : "accounts"} · {({ plaid: "Plaid", simplefin: "SimpleFIN", snaptrade: "SnapTrade", csv: "CSV import" } as Record<string, string>)[c.provider as string] ?? "Demo data"}</span>
                  </span>
                  <span className="sync"><span className={dot} />{label}{c.status === "ok" && !isSyncing ? ` ${relativeTime(c.last_synced_at as Date)}` : ""}</span>
                  {c.status === "needs_reauth" && c.provider === "plaid" ? <PlaidLinkButton connectionId={String(c.id)} label="Reconnect" className="btn btn-secondary btn-sm" /> : null}
                  <MoreMenu label={`Actions for ${name}`}>
                    <ActionButton action={syncConnectionNow.bind(null, String(c.id))} className="">Sync now</ActionButton>
                    {c.provider === "plaid" ? <PlaidLinkButton connectionId={String(c.id)} label="Reconnect" className="" /> : null}
                    <ActionButton action={removeConnection.bind(null, String(c.id), true)} className=""
                      confirm={{ title: `Disconnect ${name}?`, body: "Stops syncing and revokes access at the provider. Past transactions and balance history are kept.", cta: "Disconnect, keep history" }}>
                      Disconnect, keep history
                    </ActionButton>
                    <ActionButton action={removeConnection.bind(null, String(c.id), false)} className="danger"
                      confirm={{ title: `Remove ${name}?`, body: `Removes ${name} and its ${accts.length} ${accts.length === 1 ? "account" : "accounts"}. All their transactions and balance history will be deleted.`, cta: "Remove institution" }}>
                      Remove and delete data
                    </ActionButton>
                  </MoreMenu>
                </div>
                {c.error && c.status !== "ok" ? <p className="help" style={{ padding: "0 16px 10px 56px" }}>{String(c.error).split("\n")[0]}</p> : null}
                {accts.map((a) => (
                  <div key={String(a.account_id)} className="conn-row" style={{ paddingLeft: 56, minHeight: 40 }}>
                    <span className="acct-main"><span className="acct-sub" style={{ color: a.hidden ? "var(--text-3)" : "var(--text)" }}>{String(a.name)} <span className="mask">{mask(a.mask as string)}</span>{a.hidden ? " · hidden from totals" : ""}</span></span>
                    <span className="num acct-sub">{money(Number(a.net_worth_contribution), { currency: String(a.currency ?? p.baseCurrency), base: p.baseCurrency })}</span>
                    <ActionButton action={toggleAccountHidden.bind(null, String(a.account_id), !a.hidden)} className="btn btn-ghost btn-sm">{a.hidden ? "Show" : "Hide"}</ActionButton>
                  </div>
                ))}
              </div>
            );
          })}
        </section>

        <section className="card" id="ai">
          <div className="card-head"><h2 className="card-title">AI access (MCP)</h2>{mcp ? <span className="muted">last used {relativeTime(mcp.at)}</span> : null}</div>
          <div className="field"><span className="label">Server URL</span><CopyField value={`${env.baseUrl}/api/mcp`} /></div>
          <p className="help">In claude.ai: Settings → Connectors → Add custom connector. In Claude Code: <code>claude mcp add --transport http bursar {env.baseUrl}/api/mcp</code></p>
          <h3 className="label mt-4">Connected apps</h3>
          {grantsError ? <p className="help mt-1">Connected apps can&rsquo;t be listed ({grantsError.replace(/[!.]+$/, "")}). Check that Supabase&rsquo;s OAuth server is enabled (<Link className="card-link" href="/setup">Setup</Link>).</p>
            : grants.length === 0 ? <p className="help mt-1">No AI apps connected. Add the server URL above as a custom connector.</p>
            : grants.map((g) => {
              const id = g.client.client_id ?? g.client.id ?? "";
              const host = g.client.redirect_uris?.[0] ? (() => { try { return new URL(g.client.redirect_uris![0]).hostname; } catch { return ""; } })() : "";
              return (
                <div key={id} className="row-between mt-2">
                  <span><b>{g.client.name ?? g.client.client_name ?? "Unnamed app"}</b> <span className="muted">{host ? `· ${host} ` : ""}· connected {plainDate(g.granted_at.slice(0, 10))}</span></span>
                  <ActionButton action={revokeClient.bind(null, id)} className="btn btn-danger btn-sm"
                    confirm={{ title: "Revoke access?", body: "The app loses access immediately for new sessions; an access token it already holds stays valid until it expires (about an hour).", cta: "Revoke" }}>Revoke</ActionButton>
                </div>
              );
            })}
        </section>

        <section className="card card-flush" id="rules">
          <div className="card-head card-head-row">
            <h2 className="card-title">Rules</h2>
            <ReapplyButton />
          </div>
          <p className="help" style={{ padding: "0 16px 8px" }}>Categorize transactions automatically. Rules run on every sync and when you change them. Your own category choices always win; the first matching rule (top to bottom) wins over the bank&rsquo;s category.</p>
          {rules.length === 0 ? <p className="help" style={{ padding: "8px 16px 12px" }}>No rules yet. Add one below.</p> : null}
          {rules.map((r) => {
            const bits = [
              r.match.merchant_contains ? `merchant contains “${r.match.merchant_contains}”` : null,
              r.match.description_contains ? `description contains “${r.match.description_contains}”` : null,
              r.match.amount_min != null || r.match.amount_max != null ? `amount ${r.match.amount_min != null ? money(r.match.amount_min, { currency: p.baseCurrency }) : "any"} to ${r.match.amount_max != null ? money(r.match.amount_max, { currency: p.baseCurrency }) : "any"}` : null,
              r.match.account_id ? "one account" : null,
              r.match.provider_category ? `bank category ${categoryLabel(r.match.provider_category)}` : null,
            ].filter(Boolean).join(" · ");
            const does = [r.action.category ? `→ ${categoryLabel(r.action.category)}` : null, r.action.is_transfer === true ? "mark as transfer" : r.action.is_transfer === false ? "not a transfer" : null].filter(Boolean).join(", ");
            return (
              <div key={r.id} className={`rule-row ${r.enabled ? "" : "is-off"}`}>
                <span className="acct-main">
                  <span className="acct-name">{r.name}{!r.enabled ? <span className="badge badge-neutral">Off</span> : null}</span>
                  <span className="acct-sub">{bits} {does}</span>
                </span>
                <span className="muted num" title="Transactions this rule's conditions match">{r.matches} {r.matches === 1 ? "match" : "matches"}</span>
                <ActionButton action={setRuleEnabled.bind(null, r.id, !r.enabled)} className="btn btn-ghost btn-sm">{r.enabled ? "Disable" : "Enable"}</ActionButton>
                <ActionButton action={deleteRule.bind(null, r.id)} className="btn btn-ghost btn-sm"
                  confirm={{ title: `Delete “${r.name}”?`, body: "Transactions it categorized go back to the bank's category (or your own choice, if you set one).", cta: "Delete rule" }}>Delete</ActionButton>
              </div>
            );
          })}
          <AddRuleForm />
        </section>

        <section className="card card-flush" id="queries">
          <div className="card-head card-head-row"><h2 className="card-title">Saved queries</h2></div>
          <p className="help" style={{ padding: "0 16px 8px" }}>Read-only SQL over the <code>agent</code> views, with optional parameters. A query can be offered to AI apps as a tool (<code>q_&lt;slug&gt;</code>) and shown as a table on the Overview. Queries run in the same read-only sandbox as the <code>query_sql</code> tool.</p>
          {queries.length === 0 ? <p className="help" style={{ padding: "8px 16px 12px" }}>No saved queries yet.</p> : null}
          {queries.map((q) => (
            <div key={q.id} className="query-item">
              <div className="query-row">
                <span className="acct-main">
                  <span className="acct-name">{q.title}
                    {q.expose_as_tool ? <span className="badge badge-outline">Tool</span> : null}
                    {q.show_on_dashboard ? <span className="badge badge-outline">Overview</span> : null}
                  </span>
                  <span className="acct-sub"><code>q_{q.slug}</code>{q.params.length ? ` · ${q.params.map((x) => x.name).join(", ")}` : ""}{q.description ? ` · ${q.description}` : ""}</span>
                </span>
                <QueryTest id={q.id} currency={p.baseCurrency} />
                <ActionButton action={deleteQuery.bind(null, q.id)} className="btn btn-ghost btn-sm"
                  confirm={{ title: `Delete “${q.title}”?`, body: "AI apps lose the tool and the Overview card disappears.", cta: "Delete query" }}>Delete</ActionButton>
              </div>
              <details className="query-edit">
                <summary className="btn-link" style={{ padding: "0 16px 10px", display: "block" }}>Edit</summary>
                <QueryForm value={{ id: q.id, slug: q.slug, title: q.title, description: q.description, sql: q.sql, params: q.params, expose_as_tool: q.expose_as_tool, show_on_dashboard: q.show_on_dashboard }} />
              </details>
            </div>
          ))}
          <details className="query-new" style={{ borderTop: queries.length ? "1px solid var(--border)" : undefined }}>
            <summary className="btn-link" style={{ padding: "12px 16px", display: "block" }}>New query</summary>
            <QueryForm />
          </details>
        </section>

        <section className="card" id="sources">
          <div className="card-head"><h2 className="card-title">Data sources</h2></div>
          <h3 className="label">SimpleFIN</h3>
          <p className="help mb-2">Recommended for banks and cards, no approval needed: <a className="card-link" href="https://beta-bridge.simplefin.org" target="_blank" rel="noreferrer">SimpleFIN Bridge</a> ($15/year) links your banks, and you paste its setup token here. Transactions go back about 90 days. A few brokerages also report holdings.</p>
          <SimplefinConnect />
          <h3 className="label mt-6">SnapTrade (investments)</h3>
          <p className="help mb-2">Brokerage holdings and activity, free for personal use: create an account at <a className="card-link" href="https://snaptrade.com/personal" target="_blank" rel="noreferrer">snaptrade.com/personal</a>, link your brokerages there, then paste your Personal API key (Client ID and Consumer key).</p>
          <SnaptradeConnect />
          <h3 className="label mt-6">Plaid {data.plaid.configured ? <span className={`badge ${data.plaid.env === "sandbox" ? "badge-warn" : "badge-outline"}`}>{data.plaid.env}</span> : <span className="badge badge-outline">not set up</span>}</h3>
          <p className="help mb-2">{data.plaid.configured ? "Paste new keys to change environment (e.g. Sandbox → Production) or rotate the secret." : "The all-in-one alternative, with 24 months of history and categories. Needs a Plaid developer account and Production approval for real banks."} See <a className="card-link" href="https://github.com/openbursar/openbursar/blob/main/docs/plaid.md" target="_blank" rel="noreferrer">going to Production</a>.</p>
          <PlaidKeysForm envLocked={data.plaid.source === "env"} current={data.plaid.env} />
          <h3 className="label mt-6">CSV import</h3>
          <p className="help">Import a bank, card or app export (Mint, YNAB, Quicken). Re-importing an overlapping file skips transactions you already have.</p>
          <div className="mt-2"><Link className="btn btn-secondary" href="/settings/import">Import CSV</Link></div>
          <h3 className="label mt-6">Demo data</h3>
          <p className="help">{hasDemo ? "Demo data is connected. Remove it from Accounts above when you're ready." : "A fictional household with 13 months of history, for trying things out."}</p>
          {!hasDemo ? <div className="mt-2"><ActionButton action={addDemo}>Load demo data</ActionButton></div> : null}
        </section>

        <section className="card card-flush" id="deployment">
          <div className="card-head card-head-row"><h2 className="card-title">Preferences &amp; deployment</h2></div>
          <dl className="dl">
            <dt>Daily sync</dt><dd>{lastCron[0] ? `Last ran ${relativeTime(lastCron[0].started_at as Date)} · ${lastCron[0].ok ? "succeeded" : "had errors"}` : "Hasn't run yet"}</dd>
            <dt>Webhooks</dt><dd>{lastHook[0] ? `Last received ${relativeTime(lastHook[0].started_at as Date)}` : "None received yet"}</dd>
            <dt>Timezone &amp; currency</dt>
            <dd>
              <form action={savePrefs} className="row">
                <input className="input" name="timezone" defaultValue={p.timezone} aria-label="Timezone" style={{ width: 200 }} />
                <input className="input" name="base_currency" defaultValue={p.baseCurrency} aria-label="Base currency" maxLength={3} style={{ width: 72 }} />
                <button className="btn btn-secondary btn-sm">Save</button>
              </form>
            </dd>
            <dt>Appearance</dt><dd><ThemeSwitch current={theme === "light" || theme === "dark" ? theme : "system"} action={setTheme} /></dd>
            <dt>Setup</dt><dd><Link className="card-link" href="/setup">Open setup checklist</Link></dd>
            <dt>Signed in as</dt><dd className="row-between" style={{ width: "100%" }}><span>{owner.email}</span><form action={signOut}><button className="btn btn-secondary btn-sm">Sign out</button></form></dd>
          </dl>
        </section>
      </div>
    </div>
  );
}
