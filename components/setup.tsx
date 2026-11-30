// First-run checklist (ui-design §5.8): one expanded step, one primary action, checks computed on the server.
import Link from "next/link";
import { dataChecks, infraChecks } from "@/lib/setup";
import { listPasskeys } from "@/lib/auth/store";
import { authEnv, requestOrigin } from "@/lib/owner";
import { relativeTime } from "@/lib/format";
import { addDemo, addSandboxBank } from "@/app/actions";
import { ActionButton, CopyField, PlaidLinkButton, SyncPoller } from "./client";
import { PlaidKeysForm } from "./setup-forms";
import { SimplefinConnect } from "./simplefin-connect";
import { IconCheck, IconWarn } from "./icons";

type State = "done" | "current" | "todo" | "fail" | "optional";
type Step = { key: string; title: string; required: boolean; done: boolean; failed?: boolean; aside?: React.ReactNode; detail?: React.ReactNode };

export async function SetupChecklist({ signedIn }: { signedIn: boolean }) {
  const infra = await infraChecks();
  const passkeys = signedIn ? await listPasskeys(authEnv().DB).catch(() => []) : [];
  const data = signedIn ? await dataChecks() : null;
  const site = await requestOrigin();
  const steps: Step[] = [];

  steps.push({
    key: "env", title: "Secret (OWNER_PASSPHRASE)", required: true, done: infra.env.ok, failed: !infra.env.ok,
    detail: <>
      <div className="errbox">{infra.env.detail}</div>
      <p>Add the missing values in Cloudflare: Workers &amp; Pages → your Worker → Settings → Variables and Secrets. <code>OWNER_PASSPHRASE</code> is the secret you chose at deploy time; it is also your setup code. Then redeploy.</p>
    </>,
  });
  steps.push({
    key: "db", title: "Database (D1) and migrations", required: true, done: infra.db.ok, failed: !infra.db.ok,
    detail: <div className="errbox">{infra.db.detail}</div>,
  });
  steps.push({
    key: "enc", title: "Encryption key", required: true, done: infra.encryption.ok, failed: !infra.encryption.ok,
    aside: infra.encryption.ok ? `from ${infra.encryption.detail}` : undefined,
    detail: <div className="errbox">{infra.encryption.detail}</div>,
  });
  steps.push({
    key: "signin", title: "Sign in as the owner", required: true, done: signedIn,
    aside: signedIn ? `${passkeys.length} ${passkeys.length === 1 ? "passkey" : "passkeys"}` : undefined,
    detail: <>
      <p>Enter your setup code and create a passkey. Face ID, Touch ID, Windows Hello or your password manager then signs you in.</p>
      <div className="row"><Link className="btn btn-primary" href="/login?next=/setup">Set up your passkey</Link></div>
      <p className="help">Passkeys are tied to this address (<b>{new URL(site).host}</b>). Decide on your final domain first, because changing it later means creating new passkeys and reconnecting AI apps.</p>
    </>,
  });

  if (data) {
    const hasConn = data.conns.length > 0;
    const syncing = data.conns.some((c) => c.syncing);
    const sourceNames = (() => {
      const label: Record<string, string> = { plaid: "Plaid", simplefin: "SimpleFIN", snaptrade: "SnapTrade", csv: "CSV import", demo: "Demo data" };
      const names = [...new Set(data.conns.map((c) => label[c.provider as string] ?? String(c.provider)))];
      for (const p of data.configured) if (!names.includes(p.name)) names.push(p.name);
      if (data.plaid.configured && data.conns.length === 0) return names.map((n) => (n === "Plaid" ? `Plaid ${data.plaid.env}` : n));
      return names;
    })();
    steps.push({
      key: "source", title: "Choose a data source", required: true, done: data.configured.length > 0 || hasConn,
      aside: sourceNames.length ? sourceNames.join(" + ") : undefined,
      detail: <>
        <p><b>Plaid</b> connects almost every US bank, card and brokerage, with 24 months of history and categories. Create a free account at <a className="card-link" href="https://dashboard.plaid.com/signup" target="_blank" rel="noreferrer">dashboard.plaid.com</a> and copy your keys from <b>Developers → Keys</b>. Sandbox works right away; real accounts need Production access (the free Trial plan covers 10 connections).</p>
        <p className="help">For banks that sign in on their own site (Chase, Bank of America, &hellip;), add this under <b>Developers → API → Allowed redirect URIs</b> in Plaid:</p>
        <CopyField value={`${site}/plaid/oauth-return`} />
        <div className="mt-2"><PlaidKeysForm envLocked={data.plaid.source === "env"} current={data.plaid.env} /></div>
        <details className="mt-2">
          <summary className="btn-link">No Plaid account? Use SimpleFIN + SnapTrade</summary>
          <div className="mt-2">
            <p className="help">SimpleFIN (about $15/year) covers bank and card transactions; SnapTrade Personal (free) covers brokerage holdings. No approval needed.</p>
            <div className="row"><Link className="btn btn-secondary" href="/settings#sources">Set up SimpleFIN and SnapTrade</Link></div>
          </div>
        </details>
        <p className="help mt-2">Just looking around? <ActionButton action={addDemo} className="btn-link">Try it with demo data</ActionButton> &mdash; a fictional household with 13 months of history. Remove it any time.</p>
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
        </div> : <>
          <p>Paste a setup token from the <a className="card-link" href="https://beta-bridge.simplefin.org" target="_blank" rel="noreferrer">SimpleFIN Bridge</a> to link your banks and cards.</p>
          <SimplefinConnect />
          {data.configured.length ? <p className="help mt-2">To add investments, connect SnapTrade in <Link className="card-link" href="/settings#sources">Settings → Data sources</Link>.</p> : null}
        </>}
        {data.plaid.env === "sandbox" ? <p className="help">In Sandbox, log into any test bank with <code>user_good</code> / <code>pass_good</code>, or <ActionButton action={addSandboxBank} className="btn-link">add a test bank instantly</ActionButton>.</p> : null}
        {!data.plaid.configured ? <p className="help mt-2">Or <ActionButton action={addDemo} className="btn-link">load demo data</ActionButton> instead.</p> : null}
      </>,
    });
    steps.push({
      key: "ai", title: "Connect Claude (or another AI)", required: false, done: !!data.mcp,
      aside: data.mcp ? `last used ${relativeTime(data.mcp.at)}` : undefined,
      detail: <>
        <p>Add this URL as a custom connector in claude.ai (Settings → Connectors → Add custom connector) or in Claude Code. You&rsquo;ll be asked to approve with your passkey.</p>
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
