import type { Child } from "hono/jsx";
// Server-rendered UI primitives (ui-design §6).
import { categoryColor, categoryLabel } from "@/lib/categories";
import { money, relativeTime, type Tone } from "@/lib/format";
import { IconBars, IconChevron, IconDown, IconGear, IconHome, IconList, IconMore, IconTrend, IconUp, IconWarn } from "./icons";

type NavItem = { href: string; label: string; Icon?: (p: { size?: number; className?: string }) => Child };

/** Desktop row (D4): four destinations, a separator, then Import and Settings. */
const NAV_MAIN: NavItem[] = [
  { href: "/", label: "Overview", Icon: IconHome },
  { href: "/transactions", label: "Transactions", Icon: IconList },
  { href: "/spending", label: "Spending", Icon: IconBars },
  { href: "/investments", label: "Investments", Icon: IconTrend },
];
const NAV_IMPORT: NavItem = { href: "/settings/import", label: "Import" };
const NAV_SETTINGS: NavItem = { href: "/settings", label: "Settings", Icon: IconGear };
/** Phone tab bar: Settings is the fifth tab until a "More" sheet exists. */
const NAV_TABS: NavItem[] = [...NAV_MAIN, NAV_SETTINGS];

/** `/` is exact; `/settings/import` belongs to Import, not Settings; everything else is a prefix match. */
export function navActive(href: string, path: string): boolean {
  if (href === "/") return path === "/";
  if (href === "/settings") return (path === href || path.startsWith(`${href}/`)) && !navActive("/settings/import", path);
  return path === href || path.startsWith(`${href}/`);
}

/** Optional review count (D3: not passed yet). Screen readers hear "7 to review". */
function NavCount({ count }: { count?: number }) {
  if (!count) return null;
  return <sup>{count}<span className="sr-only"> to review</span></sup>;
}

export function NavLinks({ variant, path, counts }: { variant: "row" | "tab"; path: string; counts?: Record<string, number> }) {
  if (variant === "tab") {
    return (
      <>
        {NAV_TABS.map(({ href, label, Icon }) => {
          if (!Icon) return null;
          // Import is not a tab, so Settings stays current for everything under /settings.
          const active = href === "/settings" ? path === href || path.startsWith(`${href}/`) : navActive(href, path);
          return (
            <a key={href} href={href} className={`tab${active ? " is-on" : ""}`} aria-current={active ? "page" : undefined}>
              <Icon /><span>{label}</span><NavCount count={counts?.[href]} />
            </a>
          );
        })}
      </>
    );
  }
  const link = ({ href, label }: NavItem) => {
    const active = navActive(href, path);
    return (
      <a key={href} href={href} className={active ? "is-on" : undefined} aria-current={active ? "page" : undefined}>
        {label}<NavCount count={counts?.[href]} />
      </a>
    );
  };
  return (
    <>
      {NAV_MAIN.map(link)}
      <i className="nav-sep" aria-hidden="true" />
      {link(NAV_IMPORT)}
      {link(NAV_SETTINGS)}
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

/** Masthead status line (D11): a 6px square plus small-caps text (written in normal case, uppercased by CSS). */
export function SyncStatus({ conns, sandbox }: { conns: ConnStatus[]; sandbox?: boolean }) {
  const env = sandbox ? <span className="ms-env">Sandbox</span> : null;
  let line: Child;
  if (!conns.length) {
    line = <span className="ms ms-none">Not connected</span>;
  } else {
    const reauth = conns.filter((c) => c.status === "needs_reauth").length;
    const failing = conns.filter((c) => c.status === "error").length;
    const bad = reauth + failing;
    const plural = (n: number) => (n === 1 ? "1 connection" : `${n} connections`);
    const times = conns.map((c) => (c.last_synced_at ? new Date(c.last_synced_at).getTime() : 0));
    const oldest = Math.min(...times);
    const newest = Math.max(...times);
    let warn = "";
    if (reauth && failing) warn = `${bad} connections need attention`;
    else if (reauth) warn = `${plural(reauth)} ${reauth === 1 ? "needs" : "need"} sign-in`;
    else if (failing) warn = `${plural(failing)} failing to sync`;
    if (conns.some((c) => c.syncing)) line = <span className="ms ms-busy">Syncing</span>;
    else if (bad) line = <a href="/settings" className="ms ms-warn">{warn}</a>;
    else if (oldest === 0) line = <span className="ms ms-stale">Never synced</span>;
    else if ((Date.now() - oldest) / 3_600_000 > 24) line = <span className="ms ms-stale">Last sync {relativeTime(new Date(oldest))}</span>;
    else line = <span className="ms ms-ok">Synced {relativeTime(new Date(newest))}</span>;
  }
  return <span className="mast-st">{env}{line}</span>;
}
