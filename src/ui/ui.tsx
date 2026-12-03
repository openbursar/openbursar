import type { Child } from "hono/jsx";
// Server-rendered UI primitives (ui-design §6).
import { categoryColor, categoryLabel } from "@/lib/categories";
import { money, moneyParts, moneyWhole, toneOf, type MoneyParts, type Tone } from "@/lib/format";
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

/** Format a compact superscript badge count, capping above 99 as "99+". */
export function formatBadgeCount(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return "";
  if (count > 99) return "99+";
  return String(Math.floor(count));
}

/** Optional review count (D3: not passed yet). Screen readers hear "7 to review". */
function NavCount({ count }: { count?: number }) {
  if (!count || count <= 0) return null;
  return (
    <sup title={count > 99 ? `${count.toLocaleString("en-US")} to review` : undefined}>
      {formatBadgeCount(count)}
      <span className="sr-only"> to review</span>
    </sup>
  );
}

/** The rail's review badge: a gold square at the right end of the row (Desk spec §2). */
function RailCount({ count }: { count?: number }) {
  if (!count || count <= 0) return null;
  return (
    <span className="rail-badge" title={count > 99 ? `${count.toLocaleString("en-US")} to review` : undefined}>
      {formatBadgeCount(count)}
      <span className="sr-only"> to review</span>
    </span>
  );
}

export function NavLinks({ variant, path, counts }: { variant: "row" | "tab" | "rail"; path: string; counts?: Record<string, number> }) {
  if (variant === "rail") {
    const item = ({ href, label }: NavItem) => {
      const active = navActive(href, path);
      return (
        <a key={href} href={href} className={active ? "is-on" : undefined} aria-current={active ? "page" : undefined}>
          <span>{label}</span><RailCount count={counts?.[href]} />
        </a>
      );
    };
    return (
      <>
        {NAV_MAIN.map(item)}
        <i className="rail-sep" aria-hidden="true" />
        {item(NAV_IMPORT)}
        {item(NAV_SETTINGS)}
      </>
    );
  }
  if (variant === "tab") {
    return (
      <>
        {NAV_TABS.map(({ href, label, Icon }) => {
          if (!Icon) return null;
          // Import is not a tab, so Settings stays current for everything under /settings.
          const active = href === "/settings" ? path === href || path.startsWith(`${href}/`) : navActive(href, path);
          return (
            <a key={href} href={href} className={`tab${active ? " is-on" : ""}`} aria-current={active ? "page" : undefined}>
              <span className="ti"><Icon /><NavCount count={counts?.[href]} /></span><span>{label}</span>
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

export function PageHead({ title, eyebrow, subtitle, aside, actions }: { title: string; eyebrow?: Child; subtitle?: Child; aside?: Child; actions?: Child }) {
  return (
    <div className="page-head">
      <div>
        {eyebrow ? <span className="lab page-eyebrow">{eyebrow}</span> : null}
        <h1>{title}</h1>
        {subtitle ? <p className="muted">{subtitle}</p> : null}
      </div>
      {aside}
      {actions ? <div className="page-actions">{actions}</div> : null}
    </div>
  );
}

export function Card({ label, action, children, flush, className = "" }: { label?: string; action?: Child; children: Child; flush?: boolean; className?: string }) {
  return (
    <section className={`sec${flush ? " sec-flush" : ""}${className ? ` ${className}` : ""}`}>
      {label ? <div className="sec-m"><h2 className="lab">{label}</h2></div> : null}
      <div className="sec-b">
        {action ? <div className="sec-h">{action}</div> : null}
        {children}
      </div>
    </section>
  );
}

/** Colour follows whether the change is good (tone); the arrow follows its direction (dir). */
export function Delta({ text, tone, period, dir }: { text: string; tone: Tone; period?: string; dir?: "up" | "down" }) {
  const d = dir ?? (tone === "positive" ? "up" : tone === "negative" ? "down" : undefined);
  return (
    <span className="said hero-delta">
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
  const { sign, whole, cents, code } = moneyParts(value, { currency, base, sign: "always" });
  return (
    <span className={`m num ${cls}`} title={value == null ? undefined : String(value)}>
      {sign}{whole}{cents ? <i className="ct">{cents}</i> : null}{code ? ` ${code}` : null}
    </span>
  );
}

/** Render any monetary amount with dimmed `.ct` cents via `moneyParts()`. */
export function Amount({
  value,
  currency,
  base,
  sign = "auto",
  className,
}: {
  value: number | null | undefined;
  currency?: string | null;
  base?: string;
  sign?: "auto" | "always";
  className?: string;
}) {
  const { sign: s, whole, cents, code } = moneyParts(value, { currency, base, sign });
  return (
    <span className={className ? `m num ${className}` : "m num"} title={value == null ? undefined : String(value)}>
      {s}{whole}{cents ? <i className="ct">{cents}</i> : null}{code ? ` ${code}` : null}
    </span>
  );
}

/** Step down hero display size by integer digit count (spec §3 & D6). */
export function heroSizeClass(formatted: string): "" | "is-7" | "is-8" {
  const intPart = formatted.split(".")[0] ?? formatted;
  const digits = (intPart.match(/\d/g) ?? []).length;
  if (digits >= 8) return "is-8";
  if (digits === 7) return "is-7";
  return "";
}

/** Return `{ ym, start, label }` for `offsetMonths` relative to `today` (YYYY-MM-DD). */
export function monthSlot(today: string, offsetMonths: number) {
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7)) - 1;
  const d = new Date(Date.UTC(y, m + offsetMonths, 1));
  const ym = d.toISOString().slice(0, 7);
  const label = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short" }).format(d);
  return { ym, start: `${ym}-01`, label };
}

/** Sum portfolio cost basis and unrealized gain, excluding positions missing them. */
export function summarizePortfolioTotals(
  rows: ReadonlyArray<Record<string, unknown>>,
): { totalCostBasis: number | null; unrealizedGain: number | null; noBasisCount: number } {
  let costBasis = 0;
  let hasBasis = false;
  let gain = 0;
  let hasGain = false;
  let noBasisCount = 0;
  for (const r of rows) {
    if (r.cost_basis == null) {
      noBasisCount += 1;
    } else {
      costBasis += Number(r.cost_basis);
      hasBasis = true;
    }
    if (r.unrealized_gain != null) {
      gain += Number(r.unrealized_gain);
      hasGain = true;
    }
  }
  return {
    totalCostBasis: hasBasis ? costBasis : null,
    unrealizedGain: hasGain ? gain : null,
    noBasisCount,
  };
}

/** Format a spending period delta; values rounding to zero at whole-dollar display yield "No change". */
export function formatSpendingDelta(delta: number, currency = "USD"): { text: string; tone: Tone } {
  if (Math.round(delta) === 0) return { text: "No change", tone: "neutral" };
  return {
    text: moneyWhole(delta, { currency, sign: "always" }),
    tone: toneOf(delta, false),
  };
}

/** Format an investment gain/loss; values rounding to zero at display precision are neutral with no sign. */
export function formatGainLoss(
  gain: number | null | undefined,
  opts: { currency?: string | null; whole?: boolean } = {},
): { text: string; tone: Tone; sign: "auto" | "always"; parts: MoneyParts } {
  const currency = opts.currency ?? "USD";
  if (gain == null || Number.isNaN(gain)) {
    return { text: "—", tone: "neutral", sign: "auto", parts: { sign: "", whole: "—", cents: "", code: "" } };
  }
  const threshold = opts.whole ? 0.5 : 0.005;
  if (Math.abs(gain) < threshold) {
    const text = opts.whole ? moneyWhole(0, { currency, sign: "auto" }) : money(0, { currency, sign: "auto" });
    const parts = opts.whole
      ? { sign: "", whole: text, cents: "", code: "" }
      : moneyParts(0, { currency, sign: "auto" });
    return { text, tone: "neutral", sign: "auto", parts };
  }
  const tone: Tone = gain > 0 ? "positive" : "negative";
  const text = opts.whole ? moneyWhole(gain, { currency, sign: "always" }) : money(gain, { currency, sign: "always" });
  const parts = opts.whole
    ? { sign: gain > 0 ? "+" : "−", whole: moneyWhole(Math.abs(gain), { currency, sign: "auto" }), cents: "", code: "" }
    : moneyParts(gain, { currency, sign: "always" });
  return { text, tone, sign: "always", parts };
}

export type CategoryLookup = {
  label(k: string | null | undefined): string;
  color(k: string | null | undefined): string | null;
};

export function CategoryChip({ category, lookup }: { category: string | null; lookup?: CategoryLookup }) {
  if (!category || category === "UNCATEGORIZED") return <span className="chip chip-uncat">Needs a category</span>;
  const color = lookup ? lookup.color(category) : categoryColor(category);
  const label = lookup ? lookup.label(category) : categoryLabel(category);
  return (
    <span className="chip">
      <span className={`dot${color ? "" : " dot-none"}`} style={color ? ({ "--c": color } as Record<string, string>) : undefined} />
      {label}
    </span>
  );
}

export function EmptyState({ title, body, action }: { title: string; body?: string; action?: Child }) {
  return (
    <div className="empty">
      <h2>{title}</h2>
      {body ? <p>{body}</p> : null}
      {action ? <div className="empty-act">{action}</div> : null}
    </div>
  );
}

export function Banner({ tone = "warn", title, detail, action }: { tone?: "warn" | "error" | "info"; title: string; detail?: string; action?: Child }) {
  return (
    <div className={`banner banner-${tone}`} role="status">
      <IconWarn />
      <div className="banner-body" title={detail ? `${title} ${detail}` : title}><b>{title}</b>{detail ? <span> {detail}</span> : null}</div>
      {action}
    </div>
  );
}

export function CardLink({ href, children }: { href: string; children: Child }) {
  return <a className="card-link" href={href}>{children}<IconChevron /></a>;
}

export function StatTile({ label, value, delta, series: _series }: { label: string; value: string; delta?: { text: string; tone: Tone; period?: string; dir?: "up" | "down" }; series?: number[] }) {
  return (
    <div className="tile">
      <div className="tile-label">{label}</div>
      <div className="tile-value">{value}</div>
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

export type SyncLine = {
  kind: "none" | "busy" | "warn" | "stale" | "ok" | "setup";
  text: string;
  time?: { label: string; datetime: string; title: string };
};

/** Pure §16 helper for the masthead setup reminder when no data source is connected yet. */
export function formatSetupReminder(done: number, total = 7): SyncLine {
  return { kind: "setup", text: `Setup ${done} of ${total}` };
}

/** Pure helper to detect cash/currency positions that have no share count. */
export function isCashPosition(r: Record<string, unknown>): boolean {
  const type = String(r.security_type ?? "").toLowerCase();
  const ticker = String(r.ticker ?? "").toUpperCase();
  return type === "cash" || ticker.startsWith("CUR:") || ticker === "$";
}

/** Sentence-case currency name ("U.S. dollar", "Canadian dollar"); falls back to the code. */
export function currencyName(code: string): string {
  const c = code.toUpperCase();
  if (c === "USD") return "U.S. dollar";
  let n = c;
  try { n = new Intl.DisplayNames("en", { type: "currency" }).of(c) ?? c; } catch { /* unknown code */ }
  const w = n.split(" ");
  if (w.length > 1) w[w.length - 1] = w[w.length - 1].toLowerCase();
  return w.join(" ");
}

/** Display-only ticker and name of a holding: a provider cash code "CUR:XXX" renders as CASH + the currency's name. Stored data is untouched. */
export function holdingLabel(r: Record<string, unknown>): { ticker: string; name: string; cash: boolean } {
  const raw = String(r.ticker ?? "");
  const m = /^CUR:([A-Za-z]{3})$/.exec(raw);
  if (m) return { ticker: "CASH", name: currencyName(m[1]), cash: true };
  return { ticker: raw || "—", name: String(r.security ?? ""), cash: isCashPosition(r) };
}

const DAY_MS = 86_400_000;

function localYmd(d: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

function partsMap(fmt: Intl.DateTimeFormat, d: Date): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of fmt.formatToParts(d)) out[p.type] = p.value;
  return out;
}

function formatClock(d: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone, hour: "numeric", minute: "2-digit", hour12: true,
  }).format(d).replace(/\s+/g, " ");
}

function formatDayMonth(d: Date, timeZone: string): string {
  const p = partsMap(new Intl.DateTimeFormat("en-US", { timeZone, day: "numeric", month: "short" }), d);
  return `${p.day} ${p.month}`;
}

function formatSyncTitle(d: Date, timeZone: string): string {
  const p = partsMap(new Intl.DateTimeFormat("en-US", {
    timeZone, weekday: "long", day: "numeric", month: "long", year: "numeric",
    hour: "numeric", minute: "2-digit", hour12: true, timeZoneName: "short",
  }), d);
  return `${p.weekday} ${p.day} ${p.month} ${p.year}, ${p.hour}:${p.minute} ${p.dayPeriod} ${p.timeZoneName}`;
}

/** Pure D16 formatter for the masthead sync line (clock time in the household timezone, oldest connection). */
export function formatSyncLine(conns: ConnStatus[], timezone = "UTC", now = Date.now()): SyncLine {
  if (!conns.length) return { kind: "none", text: "Not connected" };
  if (!timezone) timezone = "UTC";
  try { new Intl.DateTimeFormat("en", { timeZone: timezone }); } catch { timezone = "UTC"; }

  const reauth = conns.filter((c) => c.status === "needs_reauth").length;
  const failing = conns.filter((c) => c.status === "error").length;
  const bad = reauth + failing;
  const plural = (n: number) => (n === 1 ? "1 connection" : `${n} connections`);

  if (conns.some((c) => c.syncing)) return { kind: "busy", text: "Syncing" };
  if (bad) {
    const warn = reauth && failing
      ? `${bad} connections need attention`
      : reauth
        ? `${plural(reauth)} ${reauth === 1 ? "needs" : "need"} sign-in`
        : `${plural(failing)} failing to sync`;
    return { kind: "warn", text: warn };
  }

  const times = conns.map((c) => {
    const t = c.last_synced_at ? new Date(c.last_synced_at).getTime() : 0;
    return Number.isFinite(t) ? t : 0;
  });
  let oldest = Math.min(...times);
  if (oldest === 0) return { kind: "stale", text: "Never synced" };
  if (oldest > now) oldest = now; // clock skew: a future sync reads as just now

  const d = new Date(oldest);
  const datetime = d.toISOString();
  const title = formatSyncTitle(d, timezone);
  if (now - oldest > DAY_MS) {
    return { kind: "stale", text: "Last sync", time: { label: formatDayMonth(d, timezone), datetime, title } };
  }

  const today = localYmd(new Date(now), timezone);
  const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - DAY_MS).toISOString().slice(0, 10);
  const syncDay = localYmd(d, timezone);
  if (syncDay === today) {
    return { kind: "ok", text: "Synced", time: { label: formatClock(d, timezone), datetime, title } };
  }
  if (syncDay === yesterday) {
    return { kind: "ok", text: "Synced yesterday", time: { label: formatClock(d, timezone), datetime, title } };
  }
  return { kind: "stale", text: "Last sync", time: { label: formatDayMonth(d, timezone), datetime, title } };
}

/** The sync statuses to show stacked in the rail: a warning for failing connections, then the sync time of the healthy ones. Otherwise just the one line. */
export function formatSyncLines(conns: ConnStatus[], timezone = "UTC", now = Date.now()): SyncLine[] {
  const first = formatSyncLine(conns, timezone, now);
  if (first.kind !== "warn") return [first];
  const healthy = conns.filter((c) => c.status !== "needs_reauth" && c.status !== "error");
  return healthy.length ? [first, formatSyncLine(healthy, timezone, now)] : [first];
}

/** True when the sync status is too wide to share the phone masthead row with the wordmark. */
export function isLongSync(line: SyncLine, sandbox = false): boolean {
  if (sandbox || line.kind === "warn") return true;
  return line.text === "Synced yesterday";
}

/** A shorter wording for the tight top bar (721 to 999px); the full text stays in the markup for screen readers. */
function shortSyncText(s: SyncLine): string | null {
  if (s.kind !== "warn") return null;
  return /sign-in/.test(s.text) ? "Sign-in needed" : /failing/.test(s.text) ? "Sync failing" : "Needs attention";
}

/** Masthead status line (D11/D16): a 6px square plus small-caps text (written in normal case, uppercased by CSS). */
export function SyncStatus({
  conns,
  sandbox,
  timezone = "UTC",
  now,
  line: precomputed,
  extra,
  className,
}: {
  conns: ConnStatus[];
  sandbox?: boolean;
  timezone?: string;
  now?: number;
  line?: SyncLine;
  /** A second status shown after the first (stacked in the rail, dropped first when the top bar is tight). */
  extra?: SyncLine;
  className?: string;
}) {
  const env = sandbox ? <span className="ms-env">Sandbox</span> : null;
  const render = (s: SyncLine, cls = "") => {
    const short = shortSyncText(s);
    const body = s.time
      ? <span>{s.text} <time datetime={s.time.datetime} title={s.time.title}>{s.time.label}</time></span>
      : short
        ? <span><span className="ms-full">{s.text}</span><span className="ms-short" aria-hidden="true">{short}</span></span>
        : <span>{s.text}</span>;
    return s.kind === "warn"
      ? <a href="/settings" className={`ms ms-warn${cls}`}>{body}</a>
      : s.kind === "setup"
        ? <a href="/setup" className={`ms ms-setup${cls}`}>{body}</a>
        : <span className={`ms ms-${s.kind}${cls}`}>{body}</span>;
  };
  const line = render(precomputed ?? formatSyncLine(conns, timezone, now));
  const more = extra ? render(extra, " ms-extra") : null;
  return <span className={className ? `mast-st ${className}` : "mast-st"}>{env}{line}{more}</span>;
}
