import type { Child } from "hono/jsx";
import type { C } from "../ctx";
import { getCookie } from "hono/cookie";
import * as q from "@/lib/queries";
import { first, sql } from "@/lib/db";
import { prefs } from "@/lib/settings";
import { getBenchmarkEnabled } from "@/lib/benchmark";
import { requestOrigin } from "@/lib/owner";
import { dataChecks } from "@/lib/setup";
import { initials, mask, money, plainDate, relativeTime } from "@/lib/format";
import { listRules } from "@/lib/rules";
import { listSavedQueries } from "@/lib/saved-queries";
import { categoryLookup, listCategories, MAX_CUSTOM_CATEGORIES } from "@/lib/categories";
import { CategoriesManager } from "../../islands/categories-manager";
import { AddRuleForm, ReapplyButton } from "../../islands/rules-forms";
import { QueryForm, QueryTest } from "../../islands/query-forms";
import { ActionButton, CopyField, PlaidLinkButton, SyncPoller, ThemeSwitch } from "../../islands/client";
import { PlaidKeysForm } from "../../islands/setup-forms";
import { SnaptradeConnect } from "../../islands/snaptrade-connect";
import { MoreMenu, PageHead } from "../../ui/ui";
import { formProviders, ProviderConnectForm, providerName } from "../../ui/provider-forms";
import { PluginSettings } from "../../ui/plugin-settings";
import { AiAccessSection, SecuritySection } from "../../ui/auth-sections";
import { FEEDBACK_URLS, SITE_GUIDES_URL } from "../../ui/links.mjs";


const STATUS: Record<string, [string, string]> = {
  ok: ["badge badge-pos", "Synced"], needs_reauth: ["badge badge-warn", "Sign-in required"], error: ["badge badge-neg", "Sync failing"],
};

function disconnectBody(provider: string): string {
  switch (provider) {
    case "plaid": return "Stops syncing and revokes access at Plaid. Past transactions and balance history are kept.";
    case "simplefin": return "Stops syncing and deletes the stored access. Past transactions and balance history are kept. To cut access completely, also disable the app connection on the SimpleFIN Bridge.";
    case "snaptrade": return "Stops syncing and deletes the stored keys. Past transactions and balance history are kept. To cut access completely, also delete or rotate the API key in the SnapTrade dashboard.";
    default: return "Stops syncing. Past transactions and balance history are kept.";
  }
}

// The section index (spec-desk-frame section 4): each entry scrolls to a section that is already on the page.
const SECTIONS: [string, string][] = [
  ["accounts", "Connections"], ["categories", "Categories and rules"], ["queries", "Saved queries"], ["ai", "AI access"],
  ["privacy", "Privacy and data"], ["security", "Security"], ["deployment", "Preferences"], ["feedback", "Help and feedback"],
];

export function FeedbackSection() {
  return (
    <section className="card card-flush" id="feedback">
      <div className="card-head card-head-row"><h2 className="card-title">Help &amp; feedback</h2></div>
      <p className="help fb-intro">These links open GitHub in a new tab. OpenBursar sends nothing with them: no account data, no site address, no version. Posting needs a free GitHub account.</p>
      <dl className="dl fb-dl">
        <dt>Guides</dt><dd><a className="card-link" href={SITE_GUIDES_URL} target="_blank" rel="noopener noreferrer">Open the guides</a></dd>
        <dt>A question about setup or use</dt><dd><a className="card-link" href={FEEDBACK_URLS.qa} target="_blank" rel="noopener noreferrer">Ask a question</a></dd>
        <dt>An idea or request</dt><dd><a className="card-link" href={FEEDBACK_URLS.ideas} target="_blank" rel="noopener noreferrer">Suggest an idea</a></dd>
        <dt>Something is broken</dt><dd><a className="card-link" href={FEEDBACK_URLS.bug} target="_blank" rel="noopener noreferrer">Report a bug</a></dd>
        <dt>A security problem</dt><dd><a className="card-link" href={FEEDBACK_URLS.security} target="_blank" rel="noopener noreferrer">Report privately</a></dd>
      </dl>
      <p className="help fb-note">Questions, ideas and bug reports are public. Leave out balances, account numbers, transactions, tokens and your site&rsquo;s address. Security reports are private.</p>
    </section>
  );
}

export async function SettingsPage(c: C) {
  const [conns, { accounts }, data, p, lastCron, lastHook, theme, rules, queries, benchOn, categories] = await Promise.all([
    q.connections(), q.listAccounts({ includeHidden: true }), dataChecks(), prefs(),
    first<{ started_at: string; ok: number | null }>(sql`select started_at, ok from fin_sync_runs where kind = 'cron' order by started_at desc limit 1`),
    first<{ started_at: string }>(sql`select started_at from fin_sync_runs where kind = 'webhook' order by started_at desc limit 1`),
    getCookie(c, "theme"),
    listRules(), listSavedQueries(),
    getBenchmarkEnabled(),
    listCategories(),
  ]);
  const catLookup = categoryLookup(categories);
  const syncing = data.conns.some((c) => c.syncing);
  const active = conns.filter((c) => c.status !== "disconnected");
  const connectError = (c.req.query("connect_error") ?? "").slice(0, 300) || null;
  const hasDemo = active.some((c) => c.provider === "demo");

  return (
    <div className="narrow-col se-page">
      <PageHead title="Settings" />
      <SyncPoller active={syncing} />
      <nav className="se-toc" aria-label="On this page">
        {SECTIONS.map(([id, label]) => <a key={id} href={`#${id}`}>{label}</a>)}
      </nav>
      <div className="stack se-main">
        <section className="card card-flush" id="accounts">
          <div className="card-head card-head-row">
            <h2 className="card-title">Accounts</h2>
            <span className="row">
              {data.plaid.configured ? <PlaidLinkButton label="Connect account" className="btn btn-primary btn-sm" /> : <a className="btn btn-primary btn-sm" href="/setup">Connect account</a>}
            </span>
          </div>
          {active.length === 0 ? <p className="empty"><span className="muted">No connections yet.</span></p> : null}
          {active.map((c) => {
            const accts = accounts.filter((a) => a.connection_id === c.id);
            const isSyncing = data.conns.find((x) => x.id === c.id)?.syncing;
            const [statusCls, label] = STATUS[String(c.status)] ?? STATUS.ok;
            const name = String(c.institution_name ?? c.provider);
            return (
              <div key={String(c.id)}>
                <div className="conn-row">
                  <span className="mono-tile">{initials(name)}</span>
                  <span className="acct-main">
                    <span className="acct-name">{name}{c.provider === "demo" ? <span className="badge badge-neutral">Demo</span> : null}</span>
                    <span className="acct-sub">{accts.length} {accts.length === 1 ? "account" : "accounts"} · {providerName(String(c.provider))}</span>
                  </span>
                  {isSyncing
                    ? <span className="sync"><span className="spinner" />Syncing…</span>
                    : <span className={statusCls}>{label}{c.status === "ok" ? ` ${relativeTime(c.last_synced_at as string)}` : ""}</span>}
                  {c.status === "needs_reauth" && c.provider === "plaid" ? <PlaidLinkButton connectionId={String(c.id)} label="Reconnect" className="btn btn-secondary btn-sm" /> : null}
                  <MoreMenu label={`Actions for ${name}`}>
                    <ActionButton url={`/actions/connections/${c.id}/sync`} className="" label="Sync now" />
                    {c.provider === "plaid" ? <PlaidLinkButton connectionId={String(c.id)} label="Reconnect" className="" /> : null}
                    <ActionButton url={`/actions/connections/${c.id}/remove`} body={{ keepHistory: true }} className="" label="Disconnect, keep history"
                      confirm={{ title: `Disconnect ${name}?`, body: disconnectBody(String(c.provider)), cta: "Disconnect, keep history" }} />
                    <ActionButton url={`/actions/connections/${c.id}/remove`} body={{ keepHistory: false }} className="danger" label="Remove and delete data"
                      confirm={{ title: `Remove ${name}?`, body: `Removes ${name} and its ${accts.length} ${accts.length === 1 ? "account" : "accounts"}. All their transactions and balance history will be deleted.`, cta: "Remove institution" }} />
                  </MoreMenu>
                </div>
                {c.error && c.status !== "ok" ? <p className="help" style={{ padding: "0 16px 10px 56px" }}>{String(c.error).split("\n")[0]}</p> : null}
                {accts.map((a) => (
                  <div key={String(a.account_id)} className="conn-row" style={{ paddingLeft: 56, minHeight: 40 }}>
                    <span className="acct-main"><span className="acct-sub" style={{ color: a.hidden ? "var(--text-3)" : "var(--text)" }}>{String(a.name)} <span className="mask">{mask(a.mask as string)}</span>{a.hidden ? " · hidden from totals" : ""}</span></span>
                    <span className="num acct-sub">{money(Number(a.net_worth_contribution), { currency: String(a.currency ?? p.baseCurrency), base: p.baseCurrency })}</span>
                    <ActionButton url={`/actions/accounts/${a.account_id}/hidden`} body={{ hidden: !a.hidden }} className="btn btn-ghost btn-sm" label={a.hidden ? "Show" : "Hide"} />
                  </div>
                ))}
              </div>
            );
          })}
        </section>

        <section className="card" id="sources">
          <div className="card-head"><h2 className="card-title">Data sources</h2></div>
          {connectError ? <p className="err mb-2" role="alert">{connectError}</p> : null}
          <h3 className="label">SimpleFIN</h3>
          <p className="help mb-2">Recommended for banks and cards, no approval needed: <a className="card-link" href="https://beta-bridge.simplefin.org" target="_blank" rel="noreferrer">SimpleFIN Bridge</a> ($15/year) links your banks, and you paste its setup token here. Transactions go back about 90 days. A few brokerages also report holdings.</p>
          <ProviderConnectForm provider="simplefin" />
          <h3 className="label mt-6">SnapTrade (investments)</h3>
          <p className="help mb-2">Brokerage holdings and activity, free for personal use: create an account at <a className="card-link" href="https://snaptrade.com/personal" target="_blank" rel="noreferrer">snaptrade.com/personal</a>, link your brokerages there, then paste your Personal API key (Client ID and Consumer key).</p>
          <SnaptradeConnect />
          {formProviders().filter((p) => p.id !== "simplefin").map((p) => <div key={p.id}>
            <h3 className="label mt-6">{p.name}</h3>
            <p className="help mb-2">{p.description}</p>
            <ProviderConnectForm provider={p} />
          </div>)}
          <h3 className="label mt-6">Plaid {data.plaid.configured ? <span className={`badge ${data.plaid.env === "sandbox" ? "badge-warn" : "badge-outline"}`}>{data.plaid.env}</span> : <span className="badge badge-outline">not set up</span>}</h3>
          <p className="help mb-2">{data.plaid.configured ? "Paste new keys to change environment (e.g. Sandbox → Production) or rotate the secret." : <>The all-in-one alternative, with 24 months of history and categories. Needs a free Plaid account; for real banks, apply for Plaid's free <a className="card-link" href="https://plaid.com/docs/account/billing/#trial-plans" target="_blank" rel="noreferrer">Trial plan</a> (US and Canada, up to 10 bank connections). Approval is usually quick.</>} See <a className="card-link" href="https://github.com/openbursar/openbursar/blob/main/docs/plaid.md" target="_blank" rel="noreferrer">the Plaid guide</a>.</p>
          <PlaidKeysForm envLocked={data.plaid.source === "env"} current={data.plaid.env} />
          <h3 className="label mt-6">CSV import</h3>
          <p className="help">Import a bank, card or app export (Mint, YNAB, Quicken). Re-importing an overlapping file skips transactions you already have.</p>
          <div className="mt-2"><a className="btn btn-secondary" href="/settings/import">Import CSV</a></div>
          <h3 className="label mt-6">Demo data</h3>
          <p className="help">{hasDemo ? "Demo data is connected. Remove it from Accounts above when you're ready." : "A fictional household with 13 months of history, for trying things out."}</p>
          {!hasDemo ? <div className="mt-2"><ActionButton url="/actions/demo" label="Load demo data" /></div> : null}
        </section>

        <PluginSettings />

        <section className="card card-flush" id="categories">
          <div className="card-head card-head-row">
            <h2 className="card-title">Categories</h2>
          </div>
          <p className="help" style={{ padding: "0 16px 8px" }}>17 categories are built in. Add your own below and put them in any order. Spending categories carry a colour mark; income and transfers use the hollow mark.</p>
          <CategoriesManager categories={categories} maxCustom={MAX_CUSTOM_CATEGORIES} />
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
              r.match.provider_category ? `bank category ${catLookup.label(r.match.provider_category)}` : null,
            ].filter(Boolean).join(" · ");
            const does = [r.action.category ? `→ ${catLookup.label(r.action.category)}` : null, r.action.is_transfer === true ? "mark as transfer" : r.action.is_transfer === false ? "not a transfer" : null].filter(Boolean).join(", ");
            return (
              <div key={r.id} className={`rule-row ${r.enabled ? "" : "is-off"}`}>
                <span className="acct-main">
                  <span className="acct-name">{r.name}{!r.enabled ? <span className="badge badge-neutral">Off</span> : null}</span>
                  <span className="acct-sub">{bits} {does}</span>
                </span>
                <span className="muted num" title="Transactions this rule's conditions match">{r.matches} {r.matches === 1 ? "match" : "matches"}</span>
                <ActionButton url={`/actions/rules/${r.id}/enabled`} body={{ enabled: !r.enabled }} className="btn btn-ghost btn-sm" label={r.enabled ? "Disable" : "Enable"} />
                <ActionButton url={`/actions/rules/${r.id}/delete`} className="btn btn-ghost btn-sm" label="Delete"
                  confirm={{ title: `Delete “${r.name}”?`, body: "Transactions it categorized go back to the bank's category (or your own choice, if you set one).", cta: "Delete rule" }} />
              </div>
            );
          })}
          <AddRuleForm categories={categories.map(({ key, label, kind }) => ({ key, label, kind }))} />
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
                <ActionButton url={`/actions/queries/${q.id}/delete`} className="btn btn-ghost btn-sm" label="Delete"
                  confirm={{ title: `Delete “${q.title}”?`, body: "AI apps lose the tool and the Overview card disappears.", cta: "Delete query" }} />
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

        <AiAccessSection origin={requestOrigin(c.req.raw)} />

        <section className="card" id="privacy">
          <div className="card-head"><h2 className="card-title">Privacy &amp; data</h2></div>
          <div className="switch-row">
            <div className="acct-main">
              <span className="acct-name" id="benchmark-label">Download the S&amp;P 500 index for comparison</span>
              <span className="help" style={{ fontSize: "12.5px" }}>Once a day your site fetches the index's closing values from fred.stlouisfed.org. The request contains nothing about you or your accounts. Turn this off and no request is made.</span>
            </div>
            <form method="post" action="/actions/benchmark" className="switch-form">
              <input type="hidden" name="on" value={benchOn ? "0" : "1"} />
              <button type="submit" className="switch" role="switch" aria-checked={benchOn ? "true" : "false"} aria-labelledby="benchmark-label" />
              <span className="switch-state">{benchOn ? "On" : "Off"}</span>
            </form>
          </div>
        </section>

        <SecuritySection />

        <section className="card card-flush" id="deployment">
          <div className="card-head card-head-row"><h2 className="card-title">Preferences &amp; deployment</h2></div>
          <dl className="dl">
            <dt>Daily sync</dt><dd>{lastCron ? `Last ran ${relativeTime(lastCron.started_at)} · ${lastCron.ok ? "succeeded" : "had errors"}` : "Hasn't run yet"}</dd>
            <dt>Webhooks</dt><dd>{lastHook ? `Last received ${relativeTime(lastHook.started_at)}` : "None received yet"}</dd>
            <dt>Timezone &amp; currency</dt>
            <dd>
              <form method="post" action="/actions/prefs" className="row">
                <input className="input" name="timezone" value={p.timezone} aria-label="Timezone" style={{ width: 200 }} />
                <input className="input" name="base_currency" value={p.baseCurrency} aria-label="Base currency" maxLength={3} style={{ width: 72 }} />
                <button className="btn btn-secondary btn-sm">Save</button>
              </form>
            </dd>
            <dt>Appearance</dt><dd><ThemeSwitch current={theme === "light" || theme === "dark" ? theme : "system"} /></dd>
            <dt>Setup</dt><dd><a className="card-link" href="/setup">Open setup checklist</a></dd>
          </dl>
        </section>

        <FeedbackSection />
      </div>
    </div>
  );
}
