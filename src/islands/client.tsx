// Small client islands. Everything else is server-rendered.
import type { Child } from "hono/jsx";
import { useEffect, useRef, useState } from "hono/jsx";
import { IconCopy, IconMore, IconPlus, IconRefresh } from "../ui/icons";
import { island } from "./island";
import { postJson, refresh } from "./net";

const ICONS = { refresh: IconRefresh, plus: IconPlus, copy: IconCopy, more: IconMore };
export type IconName = keyof typeof ICONS;
const Icon = ({ name }: { name?: IconName }) => { const I = name ? ICONS[name] : null; return I ? <I /> : null; };

export const CopyField = island("CopyField", function CopyField({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="codefield">
      <code>{value}</code>
      <button type="button" className="btn btn-secondary btn-sm" onClick={async () => {
        await navigator.clipboard.writeText(value);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }}><IconCopy />{copied ? "Copied" : "Copy"}</button>
    </div>
  );
});

/** Re-renders the page every few seconds while a sync is running (first-sync progress). */
export const SyncPoller = island("SyncPoller", function SyncPoller({ active, everyMs = 3000 }: { active: boolean; everyMs?: number }) {
  useEffect(() => {
    if (!active) return;
    const t = setInterval(refresh, everyMs);
    return () => clearInterval(t);
  }, [active, everyMs]);
  return null;
});

// ---------- Plaid Link ----------
type PlaidHandler = { open: () => void; destroy: () => void };
declare global { interface Window { Plaid?: { create: (o: Record<string, unknown>) => PlaidHandler } } }

function loadPlaid(): Promise<void> {
  if (window.Plaid) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://cdn.plaid.com/link/v2/stable/link-initialize.js";
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("Couldn't load Plaid Link. Check your connection or ad blocker."));
    document.head.appendChild(s);
  });
}

const LINK_STATE_KEY = "ob_plaid_link";
type LinkState = { token: string; connectionId?: string };

/** Open Plaid Link and finish the connection. Used by the button and by the OAuth return page. */
export async function runPlaidLink(opts: {
  token: string; connectionId?: string; receivedRedirectUri?: string;
  onDone: () => void; onError: (msg: string) => void; onClose: () => void;
}) {
  await loadPlaid();
  const handler = window.Plaid!.create({
    token: opts.token,
    ...(opts.receivedRedirectUri ? { receivedRedirectUri: opts.receivedRedirectUri } : {}),
    onSuccess: async (public_token: string, metadata: { institution?: { name?: string; institution_id?: string } }) => {
      try {
        await postJson("/api/connect/plaid/complete", opts.connectionId ? { connection_id: opts.connectionId } : { public_token, institution: metadata.institution });
        try { sessionStorage.removeItem(LINK_STATE_KEY); } catch { /* ignore */ }
        opts.onDone();
      } catch (e) { opts.onError((e as Error).message); }
      opts.onClose();
    },
    onExit: (err: { display_message?: string; error_message?: string } | null) => {
      if (err) opts.onError(err.display_message ?? err.error_message ?? "Plaid Link closed with an error.");
      opts.onClose();
      handler.destroy();
    },
  });
  handler.open();
}

/** The link token saved before an OAuth bank redirect (read by /plaid/oauth-return). */
export function savedLinkState(): LinkState | null {
  try { return JSON.parse(sessionStorage.getItem(LINK_STATE_KEY) ?? "null"); } catch { return null; }
}

/** Opens Plaid Link (new connection, or update mode with connectionId) and completes it. */
export const PlaidLinkButton = island("PlaidLinkButton", function PlaidLinkButton({ connectionId, kind, label, className = "btn btn-primary" }: {
  connectionId?: string; kind?: "bank" | "brokerage"; label: string; className?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = async () => {
    setBusy(true); setError(null);
    try {
      const { token, redirectUri } = await postJson("/api/connect/plaid/begin", { connection_id: connectionId, options: { kind } });
      // OAuth banks leave this page and come back to /plaid/oauth-return; that page needs the same link token.
      if (redirectUri) { try { sessionStorage.setItem(LINK_STATE_KEY, JSON.stringify({ token, connectionId })); } catch { /* ignore */ } }
      await runPlaidLink({
        token, connectionId,
        onDone: refresh,
        onError: setError,
        onClose: () => setBusy(false),
      });
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <span className="row" style={{ display: "inline-flex" }}>
      <button type="button" className={className} onClick={open} disabled={busy} aria-busy={busy}>
        {busy ? <span className="spinner" /> : connectionId ? null : <IconPlus />}{label}
      </button>
      {error ? <span className="err" role="alert">{error}</span> : null}
    </span>
  );
});

/** A button that POSTs to an action route (src/web/actions.ts), shows pending/error state and reloads the page when done. */
export const ActionButton = island("ActionButton", function ActionButton({ url, body, label, icon, className = "btn btn-secondary", confirm, disabled, title }: {
  url: string; body?: unknown; label: string; icon?: IconName; className?: string;
  confirm?: { title: string; body: string; cta: string }; disabled?: boolean; title?: string;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dlg = useRef<HTMLDialogElement>(null);
  const run = async () => {
    setPending(true); setError(null);
    try { await postJson(url, body); refresh(); } catch (e) { setError((e as Error).message); setPending(false); }
  };
  return (
    <>
      <button type="button" className={className} disabled={pending || disabled} aria-busy={pending} title={title}
        onClick={() => (confirm ? dlg.current?.showModal() : run())}>
        {pending ? <span className="spinner" /> : null}<Icon name={icon} />{label}
      </button>
      {error ? <span className="err" role="alert">{error}</span> : null}
      {confirm ? (
        <dialog ref={dlg} className="dialog">
          <h2>{confirm.title}</h2>
          <p>{confirm.body}</p>
          <div className="dialog-actions">
            <button type="button" className="btn btn-secondary" onClick={() => dlg.current?.close()}>Cancel</button>
            <button type="button" className="btn btn-danger-solid" onClick={() => { dlg.current?.close(); run(); }}>{confirm.cta}</button>
          </div>
        </dialog>
      ) : null}
    </>
  );
});

export const RefreshButton = ({ cooldownUntil }: { cooldownUntil?: number | null }) => {
  const mins = cooldownUntil ? Math.max(0, Math.ceil((cooldownUntil - Date.now()) / 60000)) : 0;
  return <ActionButton url="/actions/refresh" icon="refresh" label="Refresh" disabled={mins > 0} title={mins > 0 ? `Available again in ${mins} min` : "Sync all connections now"} />;
};

export const ThemeSwitch = island("ThemeSwitch", function ThemeSwitch({ current }: { current: "system" | "light" | "dark" }) {
  const [pending, setPending] = useState(false);
  return (
    <div className="segmented" role="group" aria-label="Appearance">
      {(["system", "light", "dark"] as const).map((t) => (
        <button key={t} type="button" aria-pressed={current === t} disabled={pending} onClick={async () => {
          setPending(true);
          try { await postJson("/actions/theme", { theme: t }); } catch { /* keep the old theme */ }
          refresh();
        }}>
          {t[0].toUpperCase() + t.slice(1)}
        </button>
      ))}
    </div>
  );
});

