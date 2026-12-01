import type { C } from "../ctx";
import { IconCheck, IconWarn, IconX } from "../../ui/icons";


// Rendered only for the Worker's /authorize handler (src/authorize.ts), which parses the OAuth request, binds the
// consent handle to this browser, and passes the facts in an internal header. The form posts back to /authorize
// (a plain HTML form: works without JavaScript).
type Consent = { handle: string; clientName: string; clientDomain?: string; redirectUri: string; redirectHost: string; loopback: boolean; scope: string[] };

function readConsent(raw: string | null): Consent | null {
  if (!raw) return null;
  try {
    const bin = atob(raw.replace(/-/g, "+").replace(/_/g, "/"));
    const c = JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0)))) as Consent;
    return c.handle && c.redirectHost ? c : null;
  } catch {
    return null;
  }
}

function Expired() {
  return (
    <main className="center-page">
      <div className="auth-card wide">
        <div className="bare-mast">
          <span className="word"><span className="word-b" aria-hidden="true">B</span>OpenBursar</span>
          <div className="dbl" />
        </div>
        <h1>This request has expired</h1>
        <p>Go back to the app and try connecting again.</p>
      </div>
    </main>
  );
}

export function ConsentPage(ctx: C) {
  const c = readConsent(ctx.req.header("x-ob-consent") ?? null);
  if (!c) return <Expired />;

  const where = c.loopback ? "an app on this computer" : c.redirectHost;
  const insecure = !c.loopback && !c.redirectUri.startsWith("https:");

  return (
    <main className="center-page">
      <div className="auth-card wide">
        <div className="bare-mast">
          <span className="word"><span className="word-b" aria-hidden="true">B</span>OpenBursar</span>
          <div className="dbl" />
        </div>
        <h1>Allow {c.clientName} to read your finances?</h1>
        <div className="client-block">
          <div><b>{c.clientName}</b></div>
          <div className="mt-1">Will return to <span className="host">{where}</span></div>
          <div className="help mt-1">This name is chosen by the app and isn&rsquo;t verified. Check the address above.</div>
        </div>
        {insecure ? <div className="banner banner-error"><IconWarn /><div className="banner-body"><b>Insecure address.</b><span> This app returns to a non-HTTPS address. Only allow it if you set it up yourself.</span></div></div> : null}
        <div className="perm-title">It will be able to</div>
        <ul className="perm-list">
          <li><IconCheck />See balances, transactions and holdings</li>
          <li><IconCheck />Ask for a fresh sync from your banks</li>
        </ul>
        <div className="perm-title">It will not be able to</div>
        <ul className="perm-list">
          <li><IconX />Move money or make payments</li>
          <li><IconX />Add, change or remove bank connections</li>
        </ul>
        <form method="post" action="/authorize" className="btn-pair">
          <input type="hidden" name="handle" value={c.handle} />
          <button className="btn btn-secondary btn-lg" name="decision" value="deny">Deny</button>
          <button className="btn btn-primary btn-lg" name="decision" value="allow">Allow</button>
        </form>
        <p className="help mt-3">You can revoke access any time in Settings.</p>
      </div>
    </main>
  );
}
