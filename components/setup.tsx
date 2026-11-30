// First-run checklist (ui-design §5.8): one expanded step, one primary action, checks computed on the server.
import Link from "next/link";
import { env } from "@/lib/env";
import { dataChecks, infraChecks, ownerCount, supabaseDash } from "@/lib/setup";
import { relativeTime } from "@/lib/format";
import { addDemo, addSandboxBank } from "@/app/actions";
import { ActionButton, CopyField, PlaidLinkButton, SyncPoller } from "./client";
import { PlaidKeysForm } from "./setup-forms";
import { IconCheck, IconExternal, IconWarn } from "./icons";

type State = "done" | "current" | "todo" | "fail" | "optional";
type Step = { key: string; title: string; required: boolean; done: boolean; failed?: boolean; aside?: React.ReactNode; detail?: React.ReactNode };

const Ext = ({ href, children }: { href: string; children: React.ReactNode }) => (
  <a className="btn btn-secondary" href={href} target="_blank" rel="noreferrer">{children}<IconExternal /></a>
);

export async function SetupChecklist({ signedIn, ownerEmail }: { signedIn: boolean; ownerEmail?: string }) {
  const infra = await infraChecks();
  const owners = await ownerCount();
  const data = signedIn ? await dataChecks() : null;
  const site = env.baseUrl;
  const steps: Step[] = [];

  steps.push({
    key: "env", title: "Deployment settings", required: true, done: infra.env.ok, failed: !infra.env.ok,
    detail: <>
      <div className="errbox">{infra.env.detail}</div>
      <p>The Supabase variables come from the Vercel ↔ Supabase integration. OWNER_EMAILS is the email(s) allowed to sign in. Add them in Vercel → Project → Settings → Environment Variables, then redeploy.</p>
    </>,
  });
  steps.push({
    key: "db", title: "Database", required: true, done: infra.db.ok, failed: !infra.db.ok,
    detail: <div className="errbox">{infra.db.detail}</div>,
  });
  steps.push({
    key: "enc", title: "Encryption key", required: true, done: infra.encryption.ok, failed: !infra.encryption.ok,
    aside: infra.encryption.ok ? `from ${infra.encryption.detail}` : undefined,
    detail: <div className="errbox">{infra.encryption.detail}</div>,
  });
  steps.push({
    key: "signin", title: "Sign in as an owner", required: true, done: signedIn || owners > 0, aside: ownerEmail,
    detail: <>
      <p>First, point Supabase sign-in emails at this site (one-time):</p>
      <ol>
        <li>In Supabase, open <b>Authentication → URL Configuration</b>.</li>
        <li>Set <b>Site URL</b> to <code>{site}</code></li>
        <li>Under <b>Redirect URLs</b>, add <code>{site}/auth/callback</code></li>
      </ol>
      <div className="row"><Ext href={supabaseDash("/auth/url-configuration")}>Open Supabase</Ext><Link className="btn btn-primary" href="/login?next=/setup">Sign in</Link></div>
      <p className="help">Only addresses in OWNER_EMAILS can sign in. Optional: add <code>{"{{ .Token }}"}</code> to the Magic Link email template to also get a 6-digit code.</p>
    </>,
  });

  if (data) {
    const hasConn = data.conns.length > 0;
    const syncing = data.conns.some((c) => c.syncing);
    steps.push({
      key: "source", title: "Choose a data source", required: true, done: data.plaid.configured || hasConn,
      aside: data.plaid.configured ? `Plaid ${data.plaid.env}` : hasConn ? (data.conns.some((c) => c.provider === "simplefin") ? "SimpleFIN" : "Demo data") : undefined,
      detail: <>
        <p><b>Plaid</b> connects 12,000+ US and Canadian banks, cards and brokerages. Create a free account at <a className="card-link" href="https://dashboard.plaid.com/signup" target="_blank" rel="noreferrer">dashboard.plaid.com</a>, then copy your keys from <b>Developers → Keys</b>. Start with Sandbox; you can switch to Production later without redeploying.</p>
        <PlaidKeysForm envLocked={data.plaid.source === "env"} current={data.plaid.env} />
        <p className="help">Don&rsquo;t want to apply for Plaid? <a className="card-link" href="/settings#sources">Use SimpleFIN instead</a>: no approval, $15/year.</p>
        <p className="help">No Plaid account yet? <ActionButton action={addDemo} className="btn-link">Try it with demo data</ActionButton> &mdash; a fictional household with 13 months of history. Remove it any time.</p>
      </>,
    });
    steps.push({
      key: "connect", title: "Connect your first account", required: true, done: hasConn && !syncing,
      aside: hasConn ? (syncing ? "Importing…" : `${data.conns.length} connected`) : undefined,
      detail: hasConn && syncing ? <>
        <p className="row"><span className="spinner" />Importing from {data.conns.find((c) => c.syncing)?.institution_name ?? "your bank"}… This usually takes under a minute. The page updates when it&rsquo;s done.</p>
        <SyncPoller active />
      </> : <>
        {data.plaid.configured ? <div className="row">
          <PlaidLinkButton label="Connect a bank or card" />
          <PlaidLinkButton kind="brokerage" label="Connect a brokerage" className="btn btn-secondary" />
        </div> : null}
        {data.plaid.env === "sandbox" ? <p className="help">In Sandbox, log into any test bank with <code>user_good</code> / <code>pass_good</code>, or <ActionButton action={addSandboxBank} className="btn-link">add a test bank instantly</ActionButton>.</p> : null}
        {!data.plaid.configured ? <ActionButton action={addDemo} className="btn btn-primary">Load demo data</ActionButton> : null}
      </>,
    });
    const aiOk = infra.oauthServer?.ok && infra.jwks?.ok;
    steps.push({
      key: "ai", title: "Connect Claude (or another AI)", required: false, done: !!data.mcp,
      aside: data.mcp ? `last used ${relativeTime(data.mcp.at)}` : undefined,
      detail: <>
        {!aiOk ? <>
          <p>Turn on Supabase&rsquo;s OAuth server so AI apps can ask for access (one-time):</p>
          <ol>
            <li>In Supabase, open <b>Authentication → OAuth Server</b> and enable it.</li>
            <li>Set <b>Authorization path</b> to <code>/oauth/consent</code></li>
            <li>Enable <b>Dynamic client registration</b>.</li>
            {!infra.jwks?.ok ? <li>Under <b>Project Settings → JWT Keys</b>, switch to asymmetric signing keys.</li> : null}
          </ol>
          {[infra.oauthServer, infra.jwks].filter((c) => c && !c.ok).map((c, i) => <div key={i} className="errbox">{c!.detail}</div>)}
          <div className="row"><Ext href={supabaseDash("/auth/oauth-server")}>Open Supabase</Ext></div>
        </> : null}
        <p>Then add this URL as a custom connector in claude.ai (Settings → Connectors) or Claude Code:</p>
        <CopyField value={`${site}/api/mcp`} />
        <p className="help">Try asking: &ldquo;Give me an overview of my finances.&rdquo; <Link className="card-link" href="/settings#ai">More options</Link></p>
      </>,
    });
  }

  const firstOpen = steps.find((s) => s.required && !s.done);
  const state = (s: Step): State => (s.done ? "done" : s.failed ? "fail" : s === firstOpen ? "current" : !s.required ? "optional" : "todo");
  const expanded = (s: Step) => !s.done && (s.failed || s === firstOpen || (!firstOpen && !s.required));
  const doneCount = steps.filter((s) => s.done).length;

  return (
    <section className="card card-flush">
      <div className="card-head card-head-row">
        <h2 className="card-title">Setup</h2>
        <span className="muted">{doneCount} of {steps.length} done</span>
      </div>
      <ol className="steps">
        {steps.map((s) => {
          const st = state(s);
          return (
            <li key={s.key} className={`step is-${st}`}>
              <span className={`step-mark ${st === "optional" ? "todo" : st}`} aria-hidden="true">
                {st === "done" ? <IconCheck size={12} /> : st === "fail" ? <IconWarn /> : null}
              </span>
              <div className="step-body">
                <div className="step-title">
                  <span>{s.title}<span className="sr-only"> ({st})</span></span>
                  {s.aside ? <span className="step-aside">{s.aside}</span> : st === "optional" ? <span className="badge badge-outline">Optional</span> : null}
                </div>
                {expanded(s) && s.detail ? <div className="step-detail">{s.detail}</div> : null}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
