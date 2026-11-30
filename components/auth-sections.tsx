// Settings sections for owner login: "Security" (passkeys, sign out) and "AI access" (MCP URL, approved apps).
import { removePasskeyAction, revokeGrantAction } from "@/app/auth-actions";
import { listGrants } from "@/lib/auth/grants";
import { getMcpUse, listPasskeys } from "@/lib/auth/store";
import { authEnv, requestOrigin } from "@/lib/owner";
import { plainDate, relativeTime } from "@/lib/format";
import { AddPasskey } from "./add-passkey";
import { ActionButton, CopyField } from "./client";

const day = (iso: string) => plainDate(iso.slice(0, 10));

export async function AiAccessSection() {
  const origin = await requestOrigin();
  const env = authEnv();
  let grants: Awaited<ReturnType<typeof listGrants>> = [];
  let error: string | null = null;
  let last: { at: string } | null = null;
  try {
    [grants, last] = await Promise.all([listGrants(env), getMcpUse(env.DB).then((u) => u.last)]);
  } catch (e) { error = (e as Error).message; }
  const url = `${origin}/api/mcp`;
  return (
    <section className="card" id="ai">
      <div className="card-head"><h2 className="card-title">AI access (MCP)</h2>{last ? <span className="muted">last used {relativeTime(last.at)}</span> : null}</div>
      <div className="field"><span className="label">Server URL</span><CopyField value={url} /></div>
      <p className="help">In claude.ai: Settings → Connectors → Add custom connector. In Claude Code: <code>claude mcp add --transport http bursar {url}</code>. You&rsquo;ll be asked to approve with your passkey.</p>
      <h3 className="label mt-4">Connected apps</h3>
      {error ? <p className="help mt-1">Connected apps can&rsquo;t be listed right now ({error.replace(/[!.]+$/, "")}).</p>
        : grants.length === 0 ? <p className="help mt-1">No AI apps connected. Add the server URL above as a custom connector.</p>
        : grants.map((g) => (
          <div key={g.id} className="row-between mt-2">
            <span>
              <b>{g.clientName}</b>{" "}
              <span className="muted">{g.redirectHost ? `· ${g.redirectHost} ` : ""}· connected {day(new Date(g.createdAt * 1000).toISOString())} · {g.lastUsedAt ? `last used ${relativeTime(g.lastUsedAt)}` : "not used yet"}</span>
            </span>
            <ActionButton action={revokeGrantAction.bind(null, g.id)} className="btn btn-danger btn-sm"
              confirm={{ title: "Revoke access?", body: `${g.clientName} loses access immediately, including any session it has open. It would have to ask you to approve again.`, cta: "Revoke" }}>Revoke</ActionButton>
          </div>
        ))}
    </section>
  );
}

export async function SecuritySection() {
  const env = authEnv();
  const keys = await listPasskeys(env.DB).catch(() => []);
  return (
    <section className="card" id="security">
      <div className="card-head card-head-row">
        <h2 className="card-title">Security</h2>
        <form method="post" action="/auth/logout"><button className="btn btn-secondary btn-sm">Sign out</button></form>
      </div>
      <p className="help">You sign in with a passkey. Add one on each device you use, or on a password manager, so that losing a phone doesn&rsquo;t lock you out.</p>
      <h3 className="label mt-4">Passkeys</h3>
      {keys.map((k) => (
        <div key={k.credential_id} className="row-between mt-2">
          <span>
            <b>{k.label || "Passkey"}</b>{" "}
            <span className="muted">· added {day(k.created_at)} · {k.last_used_at ? `last used ${relativeTime(k.last_used_at)}` : "not used yet"}{k.device_type === "multiDevice" ? " · synced" : ""}</span>
          </span>
          <ActionButton action={removePasskeyAction.bind(null, k.credential_id)} className="btn btn-ghost btn-sm" disabled={keys.length < 2}
            title={keys.length < 2 ? "Add another passkey before removing this one" : undefined}
            confirm={{ title: `Remove “${k.label || "Passkey"}”?`, body: "It can no longer be used to sign in. Devices that already have an open session stay signed in until the session ends.", cta: "Remove passkey" }}>Remove</ActionButton>
        </div>
      ))}
      <AddPasskey />
    </section>
  );
}
