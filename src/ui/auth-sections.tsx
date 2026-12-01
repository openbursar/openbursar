// Settings sections for owner login: "Security" (passkeys, sign out) and "AI access" (MCP URL, approved apps).
import { listGrants } from "@/lib/auth/grants";
import { getMcpUse, listPasskeys } from "@/lib/auth/store";
import { authEnv } from "@/lib/owner";
import { plainDate, relativeTime } from "@/lib/format";
import { AddPasskey } from "../islands/add-passkey";
import { ActionButton, CopyField } from "../islands/client";

const day = (iso: string) => plainDate(iso.slice(0, 10));

export async function AiAccessSection({ origin }: { origin: string }) {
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
      <p className="help">Add this URL to your AI assistant as a custom connector: Claude Duet, dots in ChatGPT, Muse, Claude, ChatGPT or any MCP client. From a terminal: <code>claude mcp add --transport http openbursar {url}</code> or <code>gemini mcp add --transport http openbursar {url}</code>. You&rsquo;ll be asked to approve it with your passkey. <a className="card-link" href="https://github.com/openbursar/openbursar/blob/main/docs/connect-your-assistant.md" rel="noreferrer" target="_blank">Steps for each assistant</a></p>
      <h3 className="label mt-4">Connected apps</h3>
      {error ? <p className="help mt-1">Connected apps can&rsquo;t be listed right now ({error.replace(/[!.]+$/, "")}).</p>
        : grants.length === 0 ? <p className="help mt-1">No AI apps connected. Add the server URL above as a custom connector.</p>
        : grants.map((g) => (
          <div key={g.id} className="row-between mt-2">
            <span>
              <b>{g.clientName}</b>{" "}
              <span className="muted">{g.redirectHost ? `· ${g.redirectHost} ` : ""}· connected {day(new Date(g.createdAt * 1000).toISOString())} · {g.lastUsedAt ? `last used ${relativeTime(g.lastUsedAt)}` : "not used yet"}</span>
            </span>
            <ActionButton url={`/actions/grants/${g.id}/revoke`} className="btn btn-danger btn-sm" label="Revoke"
              confirm={{ title: "Revoke access?", body: `${g.clientName} loses access immediately, including any session it has open. It would have to ask you to approve again.`, cta: "Revoke" }} />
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
      <div className="card-head card-head-center">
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
          <ActionButton url={`/actions/passkeys/${encodeURIComponent(k.credential_id)}/remove`} className="btn btn-ghost btn-sm" label="Remove" disabled={keys.length < 2}
            title={keys.length < 2 ? "Add another passkey before removing this one" : undefined}
            confirm={{ title: `Remove “${k.label || "Passkey"}”?`, body: "It can no longer be used to sign in. Devices that already have an open session stay signed in until the session ends.", cta: "Remove passkey" }} />
        </div>
      ))}
      <AddPasskey />
    </section>
  );
}
