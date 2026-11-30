import type { Child } from "hono/jsx";
// Server-rendered UI primitives (ui-design §6).
import { categoryColor, categoryLabel } from "@/lib/categories";
import { money, relativeTime, type Tone } from "@/lib/format";
import { IconBars, IconChevron, IconDown, IconGear, IconHome, IconList, IconMore, IconTrend, IconUp, IconWarn } from "./icons";

const NAV = [
  { href: "/", label: "Overview", Icon: IconHome },
  { href: "/transactions", label: "Transactions", Icon: IconList },
  { href: "/spending", label: "Spending", Icon: IconBars },
  { href: "/investments", label: "Investments", Icon: IconTrend },
  { href: "/settings", label: "Settings", Icon: IconGear },
];

export function NavLinks({ variant, path }: { variant: "side" | "tab"; path: string }) {
  return (
    <>
      {NAV.map(({ href, label, Icon }) => {
        const active = href === "/" ? path === "/" : path.startsWith(href);
        return (
          <a key={href} href={href} className={`${variant === "side" ? "nav-item" : "tab-item"} ${active ? "is-active" : ""}`} aria-current={active ? "page" : undefined}>
            <Icon /><span>{label}</span>
          </a>
        );
      })}
    </>
  );
}

/** A "…" menu (native <details>; src/client/behaviors.ts closes it on an outside click). */
export function MoreMenu({ children, label = "More actions" }: { children: Child; label?: string }) {
  return (
    <details className="menu">
      <summary className="btn btn-ghost btn-icon" aria-label={label}><IconMore /></summary>
      <div className="menu-pop">{children}</div>
    </details>
  );
}

export function PageHead({ title, subtitle, actions }: { title: string; subtitle?: Child; actions?: Child }) {
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {subtitle ? <p className="muted">{subtitle}</p> : null}
      </div>
      {actions ? <div className="page-actions">{actions}</div> : null}
    </div>
  );
}

export function Card({ label, action, children, flush, className = "" }: { label?: string; action?: Child; children: Child; flush?: boolean; className?: string }) {
  return (
    <section className={`card ${flush ? "card-flush" : ""} ${className}`}>
      {label ? (
        <div className={`card-head ${flush ? "card-head-row" : ""}`}>
          <h2 className={flush ? "card-title" : "card-label"}>{label}</h2>
          {action}
        </div>
      ) : null}
      {children}
    </section>
  );
}

/** Colour follows whether the change is good (tone); the arrow follows its direction (dir). */
export function Delta({ text, tone, period, dir }: { text: string; tone: Tone; period?: string; dir?: "up" | "down" }) {
  const d = dir ?? (tone === "positive" ? "up" : tone === "negative" ? "down" : undefined);
  return (
    <span className="hero-delta">
      <span className={tone === "positive" ? "pos" : tone === "negative" ? "neg" : "muted"}>
        {tone === "neutral" ? null : d === "up" ? <IconUp /> : d === "down" ? <IconDown /> : null}
        {text}
      </span>
      {period ? <span className="muted">{period}</span> : null}
    </span>
  );
}

export function Money({ value, currency, base, kind }: { value: number | null; currency?: string | null; base?: string; kind?: "transfer" | "auto" }) {
  const cls = kind === "transfer" ? "tx-amt xfer" : value != null && value > 0 ? "tx-amt in" : "tx-amt";
  return <span className={`num ${cls}`} title={value == null ? undefined : String(value)}>{money(value, { currency, base, sign: kind === "transfer" ? "auto" : "always" })}</span>;
}

export function CategoryChip({ category }: { category: string | null }) {
  const color = categoryColor(category);
  return (
    <span className="chip">
      <span className={`dot ${color ? "" : "dot-none"}`} style={color ? { background: color } : undefined} />
      {categoryLabel(category)}
    </span>
  );
}

export function EmptyState({ title, body, action }: { title: string; body?: string; action?: Child }) {
  return (
    <div className="card empty">
      <h2>{title}</h2>
      {body ? <p>{body}</p> : null}
      {action}
    </div>
  );
}

export function Banner({ tone = "warn", title, detail, action }: { tone?: "warn" | "error" | "info"; title: string; detail?: string; action?: Child }) {
  return (
    <div className={`banner banner-${tone}`} role="status">
      <IconWarn />
      <div className="banner-body"><b>{title}</b>{detail ? <span> {detail}</span> : null}</div>
      {action}
    </div>
  );
}

export function CardLink({ href, children }: { href: string; children: Child }) {
  return <a className="card-link" href={href}>{children}<IconChevron /></a>;
}

export function Sparkline({ values, w = 72, h = 24 }: { values: number[]; w?: number; h?: number }) {
  if (values.length < 2) return null;
  const min = Math.min(...values), max = Math.max(...values), span = max - min || 1;
  const pts = values.map((v, i) => [(i / (values.length - 1)) * w, h - 2 - ((v - min) / span) * (h - 4)]);
  const [lx, ly] = pts[pts.length - 1];
  return (
    <svg className="spark" width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
      <path d={"M" + pts.map((p) => p.map((n) => n.toFixed(1)).join(" ")).join("L")} />
      <circle cx={lx} cy={ly} r="2.5" />
    </svg>
  );
}

export function StatTile({ label, value, delta, series }: { label: string; value: string; delta?: { text: string; tone: Tone; period?: string; dir?: "up" | "down" }; series?: number[] }) {
  return (
    <div className="card tile">
      <div className="tile-label">{label}</div>
      <div className="tile-row">
        <div className="tile-value">{value}</div>
        {series ? <Sparkline values={series} /> : null}
      </div>
      {delta ? (
        <div className="tile-delta">
          <span className={delta.tone === "positive" ? "pos" : delta.tone === "negative" ? "neg" : "muted"}>
            {delta.tone === "neutral" ? null : (delta.dir ?? (delta.tone === "positive" ? "up" : "down")) === "up" ? <IconUp /> : <IconDown />}{delta.text}
          </span>
          {delta.period ? <span className="muted"> {delta.period}</span> : null}
        </div>
      ) : null}
    </div>
  );
}

export type ConnStatus = { status: string; last_synced_at: Date | string | null; syncing?: boolean };

/** Worst-state sync indicator (shape + text, never colour alone). */
export function SyncStatus({ conns }: { conns: ConnStatus[] }) {
  if (!conns.length) return <span className="sync"><span className="status-dot stale" />No connections</span>;
  const bad = conns.filter((c) => c.status === "needs_reauth" || c.status === "error").length;
  if (conns.some((c) => c.syncing)) return <span className="sync"><span className="spinner" />Syncing…</span>;
  if (bad) return <a href="/settings" className="sync"><span className="status-dot warn" />{bad === 1 ? "1 connection needs attention" : `${bad} connections need attention`}</a>;
  const oldest = conns.map((c) => (c.last_synced_at ? new Date(c.last_synced_at).getTime() : 0)).reduce((a, b) => Math.min(a, b));
  const ageH = (Date.now() - oldest) / 3_600_000;
  if (ageH > 24) return <span className="sync"><span className="status-dot stale" />Last synced {relativeTime(new Date(oldest))}</span>;
  const newest = conns.map((c) => (c.last_synced_at ? new Date(c.last_synced_at).getTime() : 0)).reduce((a, b) => Math.max(a, b));
  return <span className="sync"><span className="status-dot ok" />Synced {relativeTime(new Date(newest))}</span>;
}
