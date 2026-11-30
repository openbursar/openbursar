"use client";
// Small client islands. Everything else is server-rendered.
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { IconBars, IconCopy, IconGear, IconHome, IconList, IconMore, IconPlus, IconRefresh, IconTrend } from "./icons";

const NAV = [
  { href: "/", label: "Overview", Icon: IconHome },
  { href: "/transactions", label: "Transactions", Icon: IconList },
  { href: "/spending", label: "Spending", Icon: IconBars },
  { href: "/investments", label: "Investments", Icon: IconTrend },
  { href: "/settings", label: "Settings", Icon: IconGear },
];

export function NavLinks({ variant }: { variant: "side" | "tab" }) {
  const path = usePathname();
  return (
    <>
      {NAV.map(({ href, label, Icon }) => {
        const active = href === "/" ? path === "/" : path.startsWith(href);
        return (
          <Link key={href} href={href} className={`${variant === "side" ? "nav-item" : "tab-item"} ${active ? "is-active" : ""}`} aria-current={active ? "page" : undefined}>
            <Icon /><span>{label}</span>
          </Link>
        );
      })}
    </>
  );
}

export function CopyField({ value }: { value: string }) {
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
}

/** Re-renders the page every few seconds while a sync is running (first-sync progress). */
export function SyncPoller({ active, everyMs = 3000 }: { active: boolean; everyMs?: number }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => router.refresh(), everyMs);
    return () => clearInterval(t);
  }, [active, everyMs, router]);
  return null;
}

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

async function post(url: string, body: unknown) {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `Request failed (${r.status})`);
  return j;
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
        await post("/api/connect/plaid/complete", opts.connectionId ? { connection_id: opts.connectionId } : { public_token, institution: metadata.institution });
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
export function PlaidLinkButton({ connectionId, kind, label, className = "btn btn-primary", onDone }: {
  connectionId?: string; kind?: "bank" | "brokerage"; label: React.ReactNode; className?: string; onDone?: () => void;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = async () => {
    setBusy(true); setError(null);
    try {
      const { token, redirectUri } = await post("/api/connect/plaid/begin", { connection_id: connectionId, options: { kind } });
      // OAuth banks leave this page and come back to /plaid/oauth-return; that page needs the same link token.
      if (redirectUri) { try { sessionStorage.setItem(LINK_STATE_KEY, JSON.stringify({ token, connectionId })); } catch { /* ignore */ } }
      await runPlaidLink({
        token, connectionId,
        onDone: () => { onDone?.(); router.refresh(); },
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
}

/** Generic button that runs a server action and shows pending/error state. */
export function ActionButton({ action, children, className = "btn btn-secondary", confirm, disabled, title }: {
  action: () => Promise<{ error?: string } | void>; children: React.ReactNode; className?: string;
  confirm?: { title: string; body: string; cta: string }; disabled?: boolean; title?: string;
}) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const dlg = useRef<HTMLDialogElement>(null);
  const run = () => start(async () => {
    setError(null);
    const r = await action();
    if (r && r.error) setError(r.error);
  });
  return (
    <>
      <button type="button" className={className} disabled={pending || disabled} aria-busy={pending} title={title}
        onClick={() => (confirm ? dlg.current?.showModal() : run())}>
        {pending ? <span className="spinner" /> : null}{children}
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
}

export function RefreshButton({ action, cooldownUntil }: { action: () => Promise<{ error?: string } | void>; cooldownUntil?: number | null }) {
  const mins = cooldownUntil ? Math.max(0, Math.ceil((cooldownUntil - Date.now()) / 60000)) : 0;
  return (
    <ActionButton action={action} disabled={mins > 0} title={mins > 0 ? `Available again in ${mins} min` : "Sync all connections now"}>
      <IconRefresh />Refresh
    </ActionButton>
  );
}

export function MoreMenu({ children, label = "More actions" }: { children: React.ReactNode; label?: string }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) ref.current.open = false; };
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, []);
  return (
    <details className="menu" ref={ref}>
      <summary className="btn btn-ghost btn-icon" aria-label={label}><IconMore /></summary>
      <div className="menu-pop">{children}</div>
    </details>
  );
}

export function ThemeSwitch({ current, action }: { current: "system" | "light" | "dark"; action: (t: string) => Promise<void> }) {
  const [pending, start] = useTransition();
  return (
    <div className="segmented" role="group" aria-label="Appearance">
      {(["system", "light", "dark"] as const).map((t) => (
        <button key={t} type="button" aria-pressed={current === t} disabled={pending} onClick={() => start(() => action(t))}>
          {t[0].toUpperCase() + t.slice(1)}
        </button>
      ))}
    </div>
  );
}
