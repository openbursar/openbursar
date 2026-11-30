import { redirect } from "next/navigation";
import { getOwner, supabaseServer } from "@/lib/supabase/server";
import { IconCheck, IconWarn, IconX, Logo } from "@/components/icons";
import { decide } from "./actions";

export const metadata = { title: "Authorize access" };

function describeHost(uri: string): { label: string; loopback: boolean; insecure: boolean } {
  try {
    const u = new URL(uri);
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
    return { label: loopback ? "an app on this computer" : u.hostname, loopback, insecure: u.protocol !== "https:" && !loopback };
  } catch {
    return { label: uri, loopback: false, insecure: true };
  }
}

function Expired() {
  return (
    <main className="center-page">
      <div className="auth-card wide">
        <div className="row"><Logo /><b>OpenBursar</b></div>
        <h1>This request has expired</h1>
        <p>Go back to the app and try connecting again.</p>
      </div>
    </main>
  );
}

export default async function ConsentPage({ searchParams }: { searchParams: Promise<{ authorization_id?: string; expired?: string }> }) {
  const sp = await searchParams;
  const id = sp.authorization_id;
  if (!id || sp.expired) return <Expired />;
  const owner = await getOwner();
  if (!owner) redirect(`/login?next=${encodeURIComponent(`/oauth/consent?authorization_id=${id}`)}`);

  const sb = await supabaseServer();
  const { data, error } = await sb.auth.oauth.getAuthorizationDetails(id);
  if (error || !data) return <Expired />;
  // Previously approved: Supabase returns a redirect instead of details.
  if (!("authorization_id" in data)) redirect((data as { redirect_url: string }).redirect_url);

  const client = data.client as { name?: string; client_name?: string };
  const name = client.name || client.client_name || "An MCP client";
  const host = describeHost(data.redirect_uri);

  return (
    <main className="center-page">
      <div className="auth-card wide">
        <div className="row"><Logo /><b>OpenBursar</b></div>
        <h1>Allow {name} to read your finances?</h1>
        <div className="client-block">
          <div><b>{name}</b></div>
          <div className="mt-1">Will return to <span className="host">{host.label}</span></div>
          <div className="help mt-1">This name is chosen by the app and isn&rsquo;t verified. Check the address above.</div>
        </div>
        {host.insecure ? <div className="banner banner-error"><IconWarn /><div className="banner-body"><b>Insecure address.</b><span> This app returns to a non-HTTPS address. Only allow it if you set it up yourself.</span></div></div> : null}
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
        <p className="help">Signed in as {owner.email}</p>
        <form action={decide} className="btn-pair">
          <input type="hidden" name="authorization_id" value={id} />
          <button className="btn btn-secondary btn-lg" name="decision" value="deny">Deny</button>
          <button className="btn btn-primary btn-lg" name="decision" value="allow">Allow</button>
        </form>
        <p className="help mt-3">You can revoke access any time in Settings.</p>
      </div>
    </main>
  );
}
