import type { Child } from "hono/jsx";
// First-run checklist (ui-design §5.8): one expanded step, one primary action, checks computed on the server.
import { dataChecks, infraChecks } from "@/lib/setup";
import { listPasskeys } from "@/lib/auth/store";
import { authEnv } from "@/lib/owner";
import { relativeTime } from "@/lib/format";
import { ActionButton, CopyField, PlaidLinkButton, SyncPoller } from "../islands/client";
import { PlaidKeysForm } from "../islands/setup-forms";
import { ProviderConnectForm, providerName } from "./provider-forms";
import { ConnectAiLink, mcpUrl } from "./connect-ai";
import { IconCheck, IconWarn } from "./icons";
import { SETUP_STEP_TITLES } from "./setup-steps";

type State = "done" | "current" | "todo" | "fail" | "optional";
type Step = { key: string; title: string; required: boolean; done: boolean; failed?: boolean; aside?: Child; detail?: Child };

type InfraChecks = Awaited<ReturnType<typeof infraChecks>>;
type DataChecks = Awaited<ReturnType<typeof dataChecks>>;

function stepDoneFlags(infra: InfraChecks, signedIn: boolean, data: DataChecks | null) {
  const hasConn = data ? data.conns.length > 0 : false;
  const syncing = data ? data.conns.some((c) => c.syncing) : false;
  return {
    env: infra.env.ok,
    db: infra.db.ok,
    enc: infra.encryption.ok,
    signin: signedIn,
    hasConn,
    syncing,
    source: data ? data.configured.length > 0 || hasConn : false,
    connect: hasConn && !syncing,
    ai: data ? !!data.mcp : false,
  };
}

/** Compute the exact setup checklist progress (done / total) shared by SetupChecklist and AppShell. */
export async function setupChecklistProgress(signedIn: boolean): Promise<{ done: number; total: number }> {
  const [infra, data] = await Promise.all([
    infraChecks(),
    signedIn ? dataChecks() : Promise.resolve(null),
  ]);
  const f = stepDoneFlags(infra, signedIn, data);
  const statuses = [f.env, f.db, f.enc, f.signin, ...(data ? [f.source, f.connect, f.ai] : [])];
  return { done: statuses.filter(Boolean).length, total: statuses.length };
}

export async function SetupChecklist({ signedIn, site }: { signedIn: boolean; site: string }) {
  const infra = await infraChecks();
  const passkeys = signedIn ? await listPasskeys(authEnv().DB).catch(() => []) : [];
  const data = signedIn ? await dataChecks() : null;
  const f = stepDoneFlags(infra, signedIn, data);
  const steps: Step[] = [];

  steps.push({
    key: "env", title: SETUP_STEP_TITLES.env, required: true, done: f.env, failed: !f.env,
    detail: <>
      <div className="errbox">{infra.env.detail}</div>
      <p>Add the missing environment variables or secrets in your hosting settings (for Cloudflare: Workers &amp; Pages → your Worker → Settings → Variables and Secrets; for Docker/hosts: your container environment). <code>OWNER_PASSPHRASE</code> is the secret you chose at setup time; it is also your setup code. Then redeploy or restart.</p>
    </>,
  });
  steps.push({
    key: "db", title: SETUP_STEP_TITLES.db, required: true, done: f.db, failed: !f.db,
    detail: <div className="errbox">{infra.db.detail}</div>,
  });
  steps.push({
    key: "enc", title: SETUP_STEP_TITLES.enc, required: true, done: f.enc, failed: !f.enc,
    aside: f.enc ? `from ${infra.encryption.detail}` : undefined,
    detail: <div className="errbox">{infra.encryption.detail}</div>,
  });
  steps.push({
    key: "signin", title: SETUP_STEP_TITLES.signin, required: true, done: f.signin,
    aside: signedIn ? `${passkeys.length} ${passkeys.length === 1 ? "passkey" : "passkeys"}` : undefined,
    detail: <>
      <p>Enter your setup code and create a passkey. Face ID, Touch ID, Windows Hello or your password manager then signs you in.</p>
      <div className="row"><a className="btn btn-primary" href="/login?next=/setup">Set up your passkey</a></div>
      <p className="help">Passkeys are tied to this address (<b>{new URL(site).host}</b>). Decide on your final domain first, because changing it later means creating new passkeys and reconnecting AI apps.</p>
    </>,
  });

  if (data) {
    const { hasConn, syncing } = f;
    const sourceNames = (() => {
      const names = [...new Set(data.conns.map((c) => providerName(String(c.provider))))];
      for (const p of data.configured) if (!names.includes(p.name)) names.push(p.name);
      if (data.plaid.configured && data.conns.length === 0) return names.map((n) => (n === "Plaid" ? `Plaid ${data.plaid.env}` : n));
      return names;
    })();
    steps.push({
      key: "source", title: SETUP_STEP_TITLES.source, required: true, done: f.source,
      aside: sourceNames.length ? sourceNames.join(" + ") : undefined,
      detail: <>
        <p><b>Plaid</b> connects almost every US bank, card and brokerage, with 24 months of history and categories. Create a free account at <a className="card-link" href="https://dashboard.plaid.com/signup" target="_blank" rel="noreferrer">dashboard.plaid.com</a> and copy your keys from <b>Developers → Keys</b>. Sandbox works right away. For real accounts, apply for Plaid&rsquo;s free <a className="card-link" href="https://plaid.com/docs/account/billing/#trial-plans" target="_blank" rel="noreferrer">Trial plan</a> (US and Canada, up to 10 bank connections); approval is usually quick.</p>
        <p className="help">For banks that sign in on their own site (Chase, Bank of America, &hellip;), add this under <b>Developers → API → Allowed redirect URIs</b> in Plaid:</p>
        <CopyField value={`${site}/plaid/oauth-return`} />
        <div className="mt-2"><PlaidKeysForm envLocked={data.plaid.source === "env"} current={data.plaid.env} /></div>
        <details className="mt-2">
          <summary className="btn-link">No Plaid account? Use SimpleFIN + SnapTrade</summary>
          <div className="mt-2">
            <p className="help">SimpleFIN (about $15/year) covers bank and card transactions; SnapTrade Personal (free) covers brokerage holdings. No approval needed.</p>
            <div className="row"><a className="btn btn-secondary" href="/settings#sources">Set up SimpleFIN and SnapTrade</a></div>
          </div>
        </details>
        <p className="help mt-2">Just looking around? <ActionButton url="/actions/demo" className="btn-link" label="Try it with demo data" /> &mdash; a fictional household with 13 months of history. Remove it any time.</p>
        <p className="help mt-2">Not ready to connect yet? <a className="card-link" href="/?skip=1">Skip for now</a> and explore the dashboard.</p>
      </>,
    });
    steps.push({
      key: "connect", title: SETUP_STEP_TITLES.connect, required: true, done: f.connect,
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
          <ProviderConnectForm provider="simplefin" />
          {data.configured.length ? <p className="help mt-2">To add investments, connect SnapTrade in <a className="card-link" href="/settings#sources">Settings → Data sources</a>.</p> : null}
        </>}
        {data.plaid.env === "sandbox" ? <p className="help">In Sandbox, log into any test bank with <code>user_good</code> / <code>pass_good</code>, or <ActionButton url="/actions/sandbox-bank" className="btn-link" label="add a test bank instantly" />.</p> : null}
        {!data.plaid.configured ? <p className="help mt-2">Or <ActionButton url="/actions/demo" className="btn-link" label="load demo data" /> instead.</p> : null}
      </>,
    });
    steps.push({
      key: "ai", title: SETUP_STEP_TITLES.ai, required: false, done: f.ai,
      aside: data.mcp ? `last used ${relativeTime(data.mcp.at)}` : undefined,
      detail: <>
        <p>Add this address to your AI assistant as a custom connector. Claude Duet, dots in ChatGPT, Muse, Claude, ChatGPT and other MCP clients all work. You'll be asked to approve it with your passkey.</p>
        <CopyField value={mcpUrl(site)} />
        <p className="help">Try asking: &ldquo;Give me an overview of my finances.&rdquo; <a className="card-link" href="/settings#ai">More options</a>{" · "}<ConnectAiLink /></p>
      </>,
    });
  }

  const firstOpen = steps.find((s) => !s.done);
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
        {steps.map((s, i) => {
          const st = state(s);
          return (
            <li key={s.key} className={`step is-${st}`}>
              <span className={`step-mark ${st === "optional" ? "todo" : st}`} aria-hidden="true">
                {st === "done" ? <IconCheck size={12} /> : st === "fail" ? <IconWarn size={12} /> : i + 1}
              </span>
              <div className="step-body">
                <div className="step-title">
                  <span>{s.title}<span className="sr-only"> ({st})</span></span>
                  {s.aside ? <span className="step-aside">{s.aside}</span> : !s.required && !s.done ? <span className="badge badge-outline">Optional</span> : null}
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
