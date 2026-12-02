import { useEffect, useRef, useState } from "hono/jsx";
import type { GrantRow } from "@/lib/auth/grants";
import type { ConnectClientGroup } from "../ui/connect-guides";
import { fillMcpUrl, InlineRuns } from "../ui/connect-ai";
import { IconChevron, IconLink } from "../ui/icons";
import { island } from "./island";
import { postJson } from "./net";

export const CopyAddressButton = island("CopyAddressButton", function CopyAddressButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const copy = async () => {
    await navigator.clipboard.writeText(value);
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 2000);
  };
  return (
    <>
      <button type="button" className="btn btn-primary" onClick={copy}>
        <IconLink />{copied ? "Copied" : "Copy address"}
      </button>
      <span className="sr-only" aria-live="polite">{copied ? "Address copied to clipboard." : ""}</span>
    </>
  );
});

function CommandBox({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const copy = async () => {
    await navigator.clipboard.writeText(command);
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 2000);
  };
  return (
    <div className="cy-cmd">
      <code>{command}</code>
      <button type="button" className="btn btn-quiet" onClick={copy}>{copied ? "Copied" : "Copy"}</button>
      <span className="sr-only" aria-live="polite">{copied ? "Command copied to clipboard." : ""}</span>
    </div>
  );
}

export const ConnectClients = island("ConnectClients", function ConnectClients({
  groups,
  url,
  isLocal,
}: {
  groups: ConnectClientGroup[];
  url: string;
  isLocal: boolean;
}) {
  const [openIds, setOpenIds] = useState<Record<string, boolean>>({});
  const toggle = (id: string) => setOpenIds((prev) => ({ ...prev, [id]: !prev[id] }));
  const visibleGroups = isLocal ? groups.filter((g) => g.title === "Terminal agents") : groups;

  return (
    <>
      {isLocal ? (
        <p className="cy-key cy-local">
          <span>
            Web and mobile assistants need a public address. On this computer, use a terminal or desktop agent.{" "}
            <a className="card-link" href="https://github.com/openbursar/openbursar/blob/main/docs/local-mcp.md" target="_blank" rel="noreferrer">
              Local MCP guide
            </a>
          </span>
        </p>
      ) : null}
      {visibleGroups.map((group) => (
        <div key={group.title} className="cy-group">
          <div className="gh"><span className="lab">{group.title}</span></div>
          <div className="cy-list">
            {group.clients.map((client) => {
              const open = !!openIds[client.id];
              return (
                <div key={client.id} className={open ? "cy-item is-open" : "cy-item"}>
                  <button
                    type="button"
                    className="cy-row"
                    aria-expanded={open ? "true" : "false"}
                    onClick={() => toggle(client.id)}
                  >
                    <span className="cy-n">{client.name}</span>
                    <span className="cy-s">{client.hint}</span>
                    <IconChevron className="icon cy-ch" />
                  </button>
                  {open ? (
                    <div className="cy-body">
                      {client.kind === "command" && client.command ? (
                        <CommandBox command={fillMcpUrl(client.command, url)} />
                      ) : (
                        <ol className="cy-steps">
                          {client.steps.map((runs, idx) => (
                            <li key={idx}><InlineRuns runs={runs} url={url} /></li>
                          ))}
                        </ol>
                      )}
                      <p className="cy-fine">
                        {client.note ? <><InlineRuns runs={client.note} url={url} />{" "}</> : null}
                        {client.vendorUrl ? (
                          <a className="card-link" href={client.vendorUrl} target="_blank" rel="noreferrer">
                            {client.vendorLabel || "Vendor guide"}
                          </a>
                        ) : null}
                        {client.extraLinks?.map((link) => (
                          <span key={link.url}>
                            {" · "}
                            <a className="card-link" href={link.url} target="_blank" rel="noreferrer">{link.label}</a>
                          </span>
                        ))}
                      </p>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </>
  );
});

export const ConnectWatcher = island("ConnectWatcher", function ConnectWatcher({
  initialGrantIds,
}: {
  initialGrantIds: string[];
}) {
  const [connected, setConnected] = useState<GrantRow | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [revoked, setRevoked] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (connected) return;
    let active = true;
    const known = new Set(initialGrantIds);

    const check = async () => {
      if (!active || document.visibilityState === "hidden") return;
      try {
        const res = await fetch("/actions/grants", { headers: { accept: "application/json" } });
        if (res.status === 401) { active = false; return; }
        if (!res.ok) return;
        const data = (await res.json()) as { grants?: GrantRow[] };
        const fresh = data.grants?.find((g) => !known.has(g.id));
        if (fresh && active) setConnected(fresh);
      } catch {
        // ignore transient network errors during polling
      }
    };

    const onFocus = () => { void check(); };
    const onVis = () => { if (document.visibilityState === "visible") void check(); };
    const timer = setInterval(() => { void check(); }, 4000);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [connected, initialGrantIds]);

  const handleRevoke = async () => {
    if (!connected) return;
    setRevoking(true);
    setError(null);
    try {
      await postJson(`/actions/grants/${connected.id}/revoke`);
      setRevoked(true);
    } catch (e) {
      setError((e as Error).message);
      setRevoking(false);
    }
  };

  if (revoked) {
    return (
      <div className="cy-wait" aria-live="polite">
        <span className="st st-review">Waiting for your assistant</span>
        <span className="muted">Access revoked. Approve again if needed.</span>
      </div>
    );
  }

  if (connected) {
    return (
      <div className="cy-done" aria-live="polite">
        <span className="st st-ok">Connected</span>
        <div>
          <b>{connected.clientName}</b> can now read your data.{" "}
          <span className="muted">
            Connected just now{connected.redirectHost ? ` · returns to ${connected.redirectHost}` : ""}
          </span>
          {error ? <span className="err" role="alert"> {error}</span> : null}
        </div>
        <button type="button" className="btn btn-quiet" disabled={revoking} onClick={handleRevoke}>
          {revoking ? "Revoking…" : "Revoke"}
        </button>
      </div>
    );
  }

  return (
    <div className="cy-wait" aria-live="polite">
      <span className="st st-review">Waiting for your assistant</span>
      <span className="muted">Nothing connected in this session yet.</span>
    </div>
  );
});
