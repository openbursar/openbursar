# OpenBursar — UI design spec

Status: proposal for v0.1 / v0.2. Companion to `DESIGN.md`.

**Changing now:** the app is moving to the Statement style (a masthead and ruled columns instead of the sidebar and cards), one PR at a time. Section 2 and the app shell in section 4 already match the code on `main`. Section 1, the page grid in section 4, and sections 5 and 6 still describe the earlier cards layout, and section 9 is the original build plan; they will be rewritten as the Statement PRs land.

Reference render: [`docs/mockup.html`](./mockup.html) — the Overview page, light and dark, static, fake data. It predates Regalia and the Statement style, so take tokens from section 2, not from its `<style>` block.

**Contents:** 1 Direction · 2 Tokens · 3 Numbers · 4 Layout · 5 Pages · 6 Components · 7 Charts · 8 Accessibility · 9 Build order · 10 Open questions

---

## 1. Design direction

**"A quiet ledger."** The interface is a neutral, near-monochrome instrument. Numbers are the loudest thing on the screen; colour appears only where it carries information.

| Principle | What it means in practice |
|---|---|
| Ink first | 95% of pixels are neutrals. One blue accent for interaction and the primary data line. Green/red only for *change* and *state*, never decoration. |
| Dense, not cramped | 14px body, 13px table rows at 40px height, 16px card padding, 16px grid gap. No hero illustrations, no gradient cards. |
| Flat and bordered | Cards are a 1px border on a white surface, no shadow. Shadows exist only on things that float (popover, tooltip, toast, dialog). |
| Honest about data | Every screen says how fresh the data is. Stale, pending, estimated and missing values look different from settled ones. Nothing is invented for an empty state. |
| Boring technology | Plain CSS, server-rendered SVG, system behaviours (native date inputs, `<dialog>`, `<details>`). A self-hosted security-sensitive app should have little UI code to audit. |

**Why this and not a friendly consumer look:** the user owns the deployment and looks at it to *check* things (is the number right, did the sync run, what did the agent get access to). Calm and legible earns trust; playful colour and motion read as marketing.

**Not imitating anyone:** no purple/indigo gradient accent, no emoji category icons, no rounded-blob illustrations, no bank logos. The mark is a plain rounded square with three ledger lines (in the mockup). Institutions get a neutral two-letter monogram tile, not a logo.

**CSS approach: plain CSS + CSS Modules, no Tailwind.** Tokens are custom properties either way; the app has ~15 components; modules give zero runtime, no build plugin, and readable diffs for contributors. Files:

```
app/styles/tokens.css      all custom properties (section 2)
app/styles/base.css        reset, body, .num, .muted, .sr-only, focus ring
components/ui/*.tsx        + *.module.css per component
lib/format.ts              every number/date formatter (section 3)
lib/charts/*.ts            scale, ticks, path helpers (section 7)
```

---

## 2. Design tokens

**Regalia v1.0** colours, approved by Don on 2026-11-30 and swapped in by Phase 0 ([PR #3](https://github.com/openbursar/openbursar/pull/3)). The source of truth is the top of `src/client/globals.css`; the block below mirrors it. If they ever differ, the CSS wins: update this section.

Dark mode follows the OS and can be forced either way with `data-theme` on `<html>`.

**Theme switching without a flash or an inline script:** the choice is stored in a `theme` cookie (`light` | `dark`, absent = system). `src/web/layout.tsx` reads the cookie and renders `<html data-theme="…">` or no attribute. The Settings control is a three-way segmented control: System / Light / Dark.

What the tokens are for:

- **Neutrals** (`--bg`, `--surface`, `--surface-2`, `--surface-3`, `--border`, `--border-strong`, `--text`, `--text-2`, `--text-3`) are purple-tinted, not grey.
- **Accent** (`--accent`, `--accent-hover`, `--accent-solid`, `--accent-soft`, `--on-accent`) is the Regalia purple: links, selection, primary buttons.
- **Semantic pairs** (`--positive`, `--negative`, `--warning`, each with a `-soft` background) colour text and icons only.
- **New in Regalia:**
  - `--gold`, `--gold-text`, `--gold-soft`, `--on-gold`: the accent for something the owner should act on, such as unreviewed transactions. Never a status colour. `--gold-text` is the variant that is readable as text; `--gold` alone is too light for text on the light page.
  - `--info`, `--info-soft`: teal, for neutral information.
  - `--warning-mark`: the warning colour for non-text marks, such as the left rule of a notice in the Statement style. Text and icons keep `--warning`.
- **Statement structure** (added by Statement A, [PR #9](https://github.com/openbursar/openbursar/pull/9)). The Statement style builds pages from rules and type instead of cards:
  - `--rs`: the strong rule, under a masthead or above a total. Ink in light mode, gold in dark.
  - `--hair`, `--hair-2`: hairline rules between rows (`--hair`) and between columns or groups (`--hair-2`, a little stronger).
  - `--ps`: the "printed shadow" colour. `--shadow-overlay` is now a hard 3px offset in this colour, used only on things that float (popover, tooltip, toast, dialog).
  - `--sel`: the background of a selected row, a light tint of the accent.
  - `--focus`: the focus ring, ink in light mode and gold in dark. Every `:focus-visible` element gets a 2px outline in this colour, 2px out, square.
- **Shape:** `--r-sm`, `--r-md` and `--r-lg` are all 0, so corners are square. `--r-full` (999px) is unchanged.
- **Charts** (`--chart-1` … `--chart-8`, `--chart-other`, `--chart-grid`, `--chart-axis`): see the chart palette below.

```css
:root, [data-theme="light"] {
  color-scheme: light;
  --bg:#f7f4fb; --surface:#ffffff; --surface-2:#f3eef9; --surface-3:#eae2f3;
  --border:#e1dbea; --border-strong:#8c809a;
  --text:#20142d; --text-2:#5b4f69; --text-3:#6f637c;
  --accent:#8035bb; --accent-hover:#662298; --accent-solid:#662298; --accent-soft:#f2e8fd; --on-accent:#ffffff;
  --positive:#016d3c; --positive-soft:#d8f8e2;
  --negative:#b71824; --negative-soft:#fee9e8;
  --warning:#925003; --warning-soft:#feecce;
  --gold:#daa932; --gold-text:#775300; --gold-soft:#fbeec9; --on-gold:#20142d;
  --info:#007176; --info-soft:#d8f5f6; --warning-mark:#e78c08;
  --chart-1:#8a45c6; --chart-2:#f47230; --chart-3:#00b894; --chart-4:#f2a600;
  --chart-5:#ee7fac; --chart-6:#008a17; --chart-7:#257de0; --chart-8:#ec4647;
  --chart-other:#a79db3; --chart-grid:#ece6f3; --chart-axis:#cfc6da;
  --rs:var(--text); --hair:color-mix(in srgb, var(--border-strong) 38%, var(--bg)); --hair-2:color-mix(in srgb, var(--border-strong) 70%, var(--bg));
  --ps:var(--text); --sel:color-mix(in srgb, var(--accent) 8%, var(--bg)); --focus:var(--text);
  --shadow-overlay:3px 3px 0 var(--ps);
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    color-scheme: dark;
    --bg:#120a1a; --surface:#1d1228; --surface-2:#281a35; --surface-3:#352545;
    --border:#372946; --border-strong:#735e89;
    --text:#f1ecf7; --text-2:#baaec9; --text-3:#9c8fac;
    --accent:#b987eb; --accent-hover:#d1b0f4; --accent-solid:#9a56d4; --accent-soft:#3a1c54; --on-accent:#ffffff;
    --positive:#61da92; --positive-soft:#0f2e1b;
    --negative:#fb817f; --negative-soft:#451819;
    --warning:#fab45f; --warning-soft:#3b260c;
    --gold:#e7bf57; --gold-text:#ebc669; --gold-soft:#392c0c; --on-gold:#1c0f2b;
    --info:#6bcac9; --info-soft:#042f32; --warning-mark:#f8a13f;
    --chart-1:#a871e6; --chart-2:#e76624; --chart-3:#00a888; --chart-4:#d28e05;
    --chart-5:#e24d8b; --chart-6:#0aac23; --chart-7:#338ced; --chart-8:#eb6263;
    --chart-other:#6f6280; --chart-grid:#2a1c38; --chart-axis:#4a3a5c;
    --rs:var(--gold); --hair:color-mix(in srgb, var(--border-strong) 48%, var(--bg)); --hair-2:var(--border-strong);
    --ps:color-mix(in srgb, #000 60%, var(--bg)); --sel:color-mix(in srgb, var(--accent) 14%, var(--bg)); --focus:var(--gold);
    --shadow-overlay:3px 3px 0 var(--ps);
  }
}
[data-theme="dark"] {
  color-scheme: dark;
  --bg:#120a1a; --surface:#1d1228; --surface-2:#281a35; --surface-3:#352545;
  --border:#372946; --border-strong:#735e89;
  --text:#f1ecf7; --text-2:#baaec9; --text-3:#9c8fac;
  --accent:#b987eb; --accent-hover:#d1b0f4; --accent-solid:#9a56d4; --accent-soft:#3a1c54; --on-accent:#ffffff;
  --positive:#61da92; --positive-soft:#0f2e1b;
  --negative:#fb817f; --negative-soft:#451819;
  --warning:#fab45f; --warning-soft:#3b260c;
  --gold:#e7bf57; --gold-text:#ebc669; --gold-soft:#392c0c; --on-gold:#1c0f2b;
  --info:#6bcac9; --info-soft:#042f32; --warning-mark:#f8a13f;
  --chart-1:#a871e6; --chart-2:#e76624; --chart-3:#00a888; --chart-4:#d28e05;
  --chart-5:#e24d8b; --chart-6:#0aac23; --chart-7:#338ced; --chart-8:#eb6263;
  --chart-other:#6f6280; --chart-grid:#2a1c38; --chart-axis:#4a3a5c;
  --rs:var(--gold); --hair:color-mix(in srgb, var(--border-strong) 48%, var(--bg)); --hair-2:var(--border-strong);
  --ps:color-mix(in srgb, #000 60%, var(--bg)); --sel:color-mix(in srgb, var(--accent) 14%, var(--bg)); --focus:var(--gold);
  --shadow-overlay:3px 3px 0 var(--ps);
}
:root {
  --font-sans: "Source Sans 3", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  --font-display: "Fraunces", "Iowan Old Style", "Palatino Linotype", Georgia, serif;
  --font-mono: ui-monospace, "SF Mono", "Cascadia Mono", Menlo, Consolas, monospace;
  --r-sm:0; --r-md:0; --r-lg:0; --r-full:999px;
  --dur-fast:120ms; --dur-base:180ms; --ease:cubic-bezier(.2,0,0,1);
}
```

The dark block is written out twice, once inside the media query and once under `[data-theme="dark"]`, because CSS has no way to share it without a preprocessor.

### Type scale

Fonts: **Fraunces** for display (`--font-display`: page titles and the large figures) and **Source Sans 3** for everything else (`--font-sans`). Both are self-hosted from `public/fonts` (Latin subset, OFL 1.1, licence files beside them), declared with `@font-face` at the top of `src/client/globals.css`, and the two upright files (Fraunces roman, Source Sans 3) are preloaded in `src/web/layout.tsx`. No request goes to a font CDN. If a font fails to load, the stacks fall back to system serif and sans faces.

The Statement style is landing in stages. This table follows the code as it is on `main`; later Statement PRs change it, and this section changes with them.

| Token / class | Size / line | Weight | Use |
|---|---|---|---|
| `hero` | 48 / 52 (40 / 44 under 600px) | Fraunces 400, −0.025em, `opsz` 144 | Net worth. One per page. |
| `figure` | 28 / 32 | Fraunces 400, −0.02em, `opsz` 48 | Headline number of a secondary card |
| `tile-value` | 22 / 28 | 600, −0.015em | Stat tiles |
| `h1` | 28 / 1.15 | Fraunces 500, −0.015em, `opsz` 96 | Page title (`.page-head h1`) |
| `title` | 14 / 20 | 600 | Card titles, dialog titles |
| `body` | 15 / 1.45 | 400, lining figures | Default |
| `row` | 13 / 20 | 400 (500 for amounts and names) | Table and list rows, buttons, nav |
| `caption` | 12 / 16 | 400–500 | Card labels, secondary lines, chips, legends |
| `micro` | 11 / 16 | 400–500 | Axis ticks, badges, direct chart labels |

Rules: sentence case everywhere, no all-caps labels. Body text and the Fraunces figures are 400, the page title is 500, row emphasis is 500, and stat tiles and card titles are 600. Form inputs are 16px on touch devices (`@media (pointer: coarse)`) so iOS does not zoom.

**Figures:** `.num { font-variant-numeric: tabular-nums lining-nums; white-space: nowrap; }` goes on every number that sits in a column, a list, a delta, or an axis. The three display sizes (hero, figure, tile-value) keep proportional (lining) figures — tabular digits look gappy at 28px and up, and those numbers do not align with anything.

### Chart palette

Eight hues in a **fixed order**, plus a neutral for "Other". The order is the colourblind-safety mechanism: neighbours in a stack or legend are the pairs that were checked. Regalia's order (violet, orange, aqua, yellow, magenta, green, blue, red) was validated by the Design Lead with the dataviz palette validator in both themes, checking adjacent pairs.

- Never generate a ninth hue. Extra series fold into **Other** (`--chart-other`).
- In light mode orange, aqua, yellow and magenta are below 3:1 against white. That is acceptable only because every chart also ships a legend, 2px gaps between segments, and a table view. Never colour *text* with a chart colour.
- Chart green/red (slots 6, 8) mean identity, not good/bad. Semantic `--positive`/`--negative` are different values and are only used on text and icons.

**Colour follows the entity, not the rank.** Fixed assignments, so "Food & drink" is the same violet on every page and after every filter:

| Slot | Spending category (Plaid primary) | Asset class |
|---|---|---|
| 1 violet | Food & drink (`FOOD_AND_DRINK`) | Stocks |
| 2 orange | Shopping (`GENERAL_MERCHANDISE`) | ETFs |
| 3 aqua | Rent & utilities (`RENT_AND_UTILITIES`) | Mutual funds |
| 4 yellow | Transportation (`TRANSPORTATION`) | Bonds / fixed income |
| 5 magenta | Entertainment (`ENTERTAINMENT`) | Cash |
| 6 green | Travel (`TRAVEL`) | Crypto |
| 7 blue | Medical (`MEDICAL`) | — |
| 8 red | Loan payments (`LOAN_PAYMENTS`) | — |
| other | Personal care, services, home improvement, government, bank fees | Everything else |

Put this map in `lib/categories.ts` (`{ label, slot }` per Plaid primary). The Plaid enum names above are from memory — check them against Plaid's personal-finance-category taxonomy before shipping. Income and transfers get no colour: a hollow grey ring.

---

## 3. Money and number formatting

One module, `lib/format.ts`, built on `Intl.NumberFormat` / `Intl.DateTimeFormat`. Components never format numbers themselves.

### Sign and colour

| Case | Render | Colour |
|---|---|---|
| Money out (expense, fee, buy) | `−$42.18` | `--text` (default ink). **Not red.** |
| Money in (income, refund, dividend, sell proceeds) | `+$3,120.00` | `--positive` |
| Transfer between own accounts | `−$500.00` / `+$500.00` | `--text-2` (it is not spending or income) |
| Asset balance | `$4,286.03` | `--text` |
| Liability balance (card, loan) | `−$1,912.85` | `--text` — it subtracts from net worth, so the visible column adds up |
| Change that is good (net worth up, spending below typical, gain) | `↑ +$3,412 (1.2%)` | `--positive` |
| Change that is bad (net worth down, spending above typical, loss) | `↓ −$447` | `--negative` |
| No change / not comparable | `On pace`, `—` | `--text-2` |

- The minus is U+2212 `−`, never a hyphen. No parentheses for negatives.
- A sign goes before the currency symbol: `−$42.18`, not `$−42.18`.
- **Red is reserved for bad change and errors.** A page of expenses is a page of black numbers; the eye then finds the green income rows and the one red delta. This is the single most important colour rule in the app.
- Colour is always paired with a sign and, on deltas, an arrow icon — never colour alone.
- Deltas are coloured by *whether the direction is good*, not by sign: spending `↓ $312 less than typical` is green.

### Currency

- `Intl.NumberFormat(locale, { style: 'currency', currency, currencyDisplay: 'narrowSymbol' })`. Locale from the browser's `Accept-Language`, default `en-US`. Household base currency = the currency of the majority of accounts (later: a setting).
- Amounts in the base currency show the symbol only: `$1,204.00`.
- Amounts in another currency show the ISO code instead of a symbol: `1,204.00 EUR`. They are **excluded from totals** in v0.1, with a footnote under the total: "Excludes 1 account in EUR." Never sum across currencies silently.
- Unknown currency (Plaid `unofficial_currency_code`, e.g. crypto units): plain number + code.

### Precision

| Context | Format | Example |
|---|---|---|
| Table and list rows, account balances, tooltips for a single transaction | Full, 2 decimals | `−$1,912.85` |
| Hero, figure, stat tiles, chart tooltips, direct chart labels | Whole units, no decimals | `$284,913` |
| Tiles/hero at 10 million and up | Compact, 3 significant digits | `$12.4M` |
| Axis ticks | Full below 10,000 on that axis, else compact, one style per axis | `$2,000` · `$250K` · `$1.5M` |
| Deltas | Whole units + percent to 1 decimal | `+$3,412 (1.2%)` |
| Share quantities | Up to 4 decimals, trailing zeros trimmed | `12.5`, `0.0342` |
| Security price | 2 decimals (4 if under $1) | `$187.44` |

Every rounded number carries the exact value in a `title` attribute and in the table view.

### Percentages

- Change: signed, 1 decimal — `+1.2%`, `−0.4%`. Below 0.05% in magnitude: `0.0%` in `--text-2`.
- Share of a whole: unsigned — whole numbers inside a bar (`46%`), 1 decimal in a table (`46.2%`). Non-zero below 0.1%: `<0.1%`.
- Division by zero or no prior period: `—`, never `∞%` or `NaN%`.

### Dates and times

- Transaction dates are **calendar dates, not instants.** Parse `YYYY-MM-DD` as a plain date and format it without a time zone shift (`timeZone: 'UTC'` on a UTC-midnight `Date`). Otherwise transactions move a day for anyone west of UTC.
- In rows: `Nov 18` in the current year, `Nov 18, 2025` otherwise.
- Day group headers (phone list): `Today`, `Yesterday`, then `Mon, Nov 16`.
- Page subtitle and tooltips: `Wednesday, November 18` / `Nov 18, 2026`.
- Sync times are instants, shown relative under 24 hours (`12 min ago`, `3 h ago`), then `Nov 14 at 9:02 AM`. Wrap in `<time datetime="…">` with the absolute time as `title`.
- Ranges: `Nov 1 – 18` (en dash), `Oct 28 – Nov 18`, `Nov 18, 2025 – Nov 18, 2026`.
- Month axis ticks: `Mar`, with the year added on January: `Jan ’26`.

### Pending, estimated, stale

| State | Treatment |
|---|---|
| Pending transaction | Merchant and amount in `--text-2`, plus an outline badge `Pending` after the merchant. **Included** in totals (it is real spending). No italics, no opacity. |
| Estimated amount (upcoming bill predicted from a recurring stream) | Amount followed by `est.` in `--text-2` |
| Stale balance (connection broken) | Amount in `--text-2`, a warning badge `Reconnect needed` on the row, "last updated Nov 14" in the banner |
| Missing value | `—` in `--text-3` |

---

## 4. Layout and navigation

### App shell: masthead and nav row; bottom tab bar on phones

Statement B ([PR #13](https://github.com/openbursar/openbursar/pull/13)) replaced the sidebar with a masthead across the top. The source is `src/web/shell.tsx` (structure), `NavLinks` and `SyncStatus` in `src/ui/ui.tsx`, and the shell rules in `src/client/globals.css`.

```
wider than 720px                                                         720px and below
┌────────────────────────────────────────────────────────────────────┐   ┌───────────────────────────┐
│ [B] OpenBursar                  ■ SANDBOX   ■ SYNCED 9:41 AM       │   │ [B] OpenBursar            │
│ ══════════════════════════════════════════════════════════════════ │   │ ■ SYNCED 9:41 AM          │
│ OVERVIEW  TRANSACTIONS  SPENDING  INVESTMENTS  │  IMPORT  SETTINGS │   │ ═════════════════════════ │
│ ────────────────────────────────────────────────────────────────── │   │ page, one column          │
│                                                                    │   │ …                         │
│ page content, at most 1008px wide, centred                         │   ├───────────────────────────┤
│                                                                    │   │  ⌂    ≡    ▮    ↗    ✲    │
│                                                                    │   │ OVER TRAN SPEN INVE SETT  │
└────────────────────────────────────────────────────────────────────┘   └───────────────────────────┘
                                                                         tab bar: sticky, 56px + safe area
```

| Part | Spec |
|---|---|
| Skip link | "Skip to content", first in the page, off-screen until focused; jumps to `main#main` |
| Width | Masthead and `main` share `.wrap`: `min(100%, 1008px)`, centred, 24px side padding (20px at 720px and below) |
| Wordmark | A 24px `--gold` square holding a serif "B" in `--on-gold`, then "OpenBursar" in Fraunces 500 22px. Links to Overview |
| Status line | Right of the wordmark, 11px, 600, uppercase with 0.1em tracking. A 6px square, then the text. Square colour by state: `--positive` synced, `--accent` syncing, `--warning-mark` needs attention, `--text-3` stale. When Plaid is on Sandbox, a gold-square "Sandbox" comes first |
| Status text | "Not connected" (no square), "Syncing", "Synced 9:41 AM" (today), "Synced yesterday 9:41 AM", "Last sync 28 Nov" (older than a day), "Never synced". Times are the oldest connection's, in the household timezone, with the full date and zone in a tooltip. Problems read "1 connection needs sign-in", "2 connections failing to sync" or "3 connections need attention", and link to Settings |
| Double rule | 6px: 2px `--rs` on top, 1px `--rs` below (`.dbl`) |
| Nav row | Overview, Transactions, Spending, Investments, a 1px × 16px `--hair-2` separator, then Import and Settings. Links 46px high, 12px 600 uppercase, 0.1em tracking, 30px apart (22px at 880px and below), `--text-2`. Hover and current: `--text` with a 2px `--accent` underline that grows from the left in 120ms (no animation with reduced motion). Current link has `aria-current="page"`. 1px `--hair` rule under the row. Scrolls sideways rather than wrapping |
| Review count | An optional gold serif superscript after a nav label (for example, transactions to review). Screen readers hear "7 to review". Not wired to data yet |
| Tab bar (≤ 720px) | Replaces the nav row. 5 equal columns: Overview, Transactions, Spending, Investments, Settings (Import lives under Settings). Sticky at the bottom, `--bg`, 1px `--rs` top rule, `env(safe-area-inset-bottom)` padding. Each tab 56px: 20px icon over a 10.5px 600 uppercase label. Current tab: `--text` and a 2px `--accent` rule on its top edge |
| Page header | Unchanged for now: `h1` in Fraunces 500 28px, subtitle 13px, page actions on the right |
| Icons | Inline SVG in `src/ui/icons.tsx`, 16px box (20px in the tab bar), `currentColor`; no icon library |

Login, OAuth consent and first-run error pages use no shell: a centred card on `--bg`.

### Page grid

- `main`: the shell's `.wrap` (above), with 24px above and 48px below the content (16px and 32px at 720px and below).
- 12 columns, 16px gap (12px under 600px), `align-items: start`.
- Card padding 16px. Cards holding a list or table are "flush": 0 padding, a 12px 16px header with a bottom hairline, rows run edge to edge.
- Vertical rhythm: 16px between cards, 12px between a card header and its body.

| Breakpoint | Behaviour |
|---|---|
| ≥ 860px | Grid spans as drawn per page. (The nav row becomes the tab bar at 720px, set by the shell, not the grid.) |
| 600–859px | Every card spans 12. Stat tiles 2 × 2. |
| < 600px (target 375px) | Tighter padding and gaps. Hero 40px. Sparklines in tiles hidden. Tables become two-line lists. Filter bar collapses to search + a "Filters" button. Every second x-axis label hidden. |

Nothing scrolls horizontally at 375px except an explicitly scrollable wide table (positions), which pins its first column.

---

## 5. Pages

### 5.1 Overview

**Purpose:** answer "where do I stand, and is the data current?" in five seconds. Mirrors the MCP `overview` tool so the human and the agent see the same facts. See `mockup.html`.

```
┌ banner: connection problem (only when one exists) ───────────────────────┐
┌ Net worth ───────────────────────── [1M 3M 6M 1Y All] ┐ ┌ Spending this month ┐
│ $284,913                                              │ │ $3,946              │
│ ↑ +$3,412 (1.2%) past 30 days                         │ │ ↓ $312 less than    │
│ $290K ┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈╭──● │ │   typical by Nov 18 │
│ $270K ┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈╭────────╯           │ │ ─ This month ─ Typ. │
│ $250K ┈┈┈┈┈╭──────────╯                            │ │      ╭──────── $5,400│
│ $230K ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌ │ │  ╭──● $3,946        │
│        Jan ’26   Mar    May    Jul    Sep    Nov      │ │ Nov 1  10   20   30 │
│ Assets $287,480.40   Liabilities −$2,567.40           │ │ View spending ›     │
└───────────────────────────────────────── span 8 ──────┘ └────────── span 4 ───┘
┌ Cash ────────┐ ┌ Investments ─┐ ┌ Credit cards ┐ ┌ Income this mo. ┐   4 × span 3
│ $18,420  ⌇   │ │ $269,060  ⌇  │ │ −$2,567  ⌇   │ │ $6,240  ⌇       │
│ ↑ +$1,204    │ │ ↑ +$2,655    │ │ ↓ −$447      │ │ On pace         │
└──────────────┘ └──────────────┘ └──────────────┘ └─────────────────┘
┌ Accounts ───────────────── Manage › ┐ ┌ Upcoming bills ── −$2,365.19 / 14 d ┐
│ Cash                     $18,420.17 │ │ Nov 21  Citywide Power   −$84.20 est.│
│ [NB] Everyday Checking    $4,286.03 │ │ Nov 22  Streamly             −$15.99 │
│ [NB] High-Yield Savings  $14,134.14 │ └──────────────────────────────────────┘
│ Credit cards             −$2,567.40 │ ┌ Recent transactions ───── View all › ┐
│ [SC] Rewards Visa        −$1,912.85 │ │ Nov 18  Corner Market [Pending]      │
│ [HC] Platinum ⚠ Reconnect  −$654.55 │ │              ● Food & drink  −$42.18 │
│ Investments             $269,060.23 │ │ Nov 17  Payroll   ○ Income +$3,120.00│
└───────────────────────── span 7 ────┘ └────────────────────────── span 5 ────┘
```

| Element | Chart / form | Why |
|---|---|---|
| Net worth | Hero figure + single-series **line with a 10% area wash**, daily points, range presets | Trend of one quantity over time. The y-axis does **not** start at zero (it would flatten a year of change into a straight line); the area wash is therefore decorative, kept at 10% so it does not read as magnitude. |
| Spending this month | **Cumulative pace lines**: this month in `--chart-1` with an end dot, typical month (mean of the last 3 full months, by day of month) in `--chart-other`. Y-axis from zero. | "Am I ahead or behind?" is a comparison of two running totals. A bar of month-to-date versus a monthly average always looks fine until the 30th; the pace line is right every day. |
| Cash / Investments / Credit / Income | Stat tiles with 30-day sparkline | Single current values with a trend — a number, not a chart. |
| Accounts | Grouped list with subtotals | Exact balances, read by name. |
| Upcoming bills, recent transactions | Compact lists, five rows each | Lookup, not comparison. |

Range presets are links (`?range=1y`), so the chart re-renders on the server; the default is 1Y, or All while there is less than a year of history.

**Thin-history states (these are the common first-week experience, design them first):**
- Fewer than 2 snapshots: hero number only, and in place of the chart a 120px panel: "Net-worth history starts today. This chart fills in as daily snapshots are recorded."
- 2–13 snapshots: draw the line with a dot on every point; range presets hidden.
- No full prior month of transactions: the spending card shows the figure and this month's line only; the delta line reads "Not enough history to compare yet."

### 5.2 Transactions

**Purpose:** find and verify individual transactions. Everything is URL state (`?q=&from=&to=&account=&category=&dir=&sort=&page=`), so the page is a server component, links are shareable, and Back works.

```
Transactions                                              1,284 results · −$18,402.11
┌ filter bar ───────────────────────────────────────────────────────────────────────┐
│ [🔍 Search merchant or description ] [Last 30 days ▾] [Account ▾] [Category ▾]    │
│ [All | Money out | Money in]                                         Clear filters │
└───────────────────────────────────────────────────────────────────────────────────┘
┌───────────────────────────────────────────────────────────────────────────────────┐
│ Date ▾   Description                    Category          Account          Amount │
│ Nov 18   Corner Market  [Pending]       ● Food & drink    Checking ••4821  −$42.18 │
│ Nov 17   Payroll — Acme Design Co.      ○ Income          Checking ••4821 +$3,120.00│
│ Nov 17   Metro Transit                  ● Transportation  Visa ••7710       −$2.90 │
│ …                                                                                 │
├───────────────────────────────────────────────────────────────────────────────────┤
│ 1–50 of 1,284                                                   ‹ Previous  Next › │
└───────────────────────────────────────────────────────────────────────────────────┘

< 600px: no header row; day groups with sticky headers
  Today                                      −$45.08
  Corner Market [Pending]                    −$42.18
  ● Food & drink · Checking ••4821
```

- Columns: Date 88px · Description flexible (min 200px, ellipsis, full text in `title`) · Category 168px · Account 168px · Amount 128px right-aligned. Row 40px. Sticky header.
- Sortable: Date (default, newest first) and Amount. Sort headers are links with `aria-sort`.
- Result summary at top right: count and net total of the filtered set — the number people actually want after filtering.
- Pagination: 50 per page, Previous / Next links. No infinite scroll (breaks Back, find-in-page and the footer).
- No chart on this page. A table is the right form for lookup; charts belong to Spending.
- v0.2: clicking a row opens a right-hand drawer (400px; full-screen sheet on phones) with raw Plaid fields — original description, category detail, location, pending/posted dates.

### 5.3 Spending (v0.2)

**Purpose:** where the money goes, how that is changing, and what recurs.

```
Spending                                    [This month ▾]  [All accounts ▾]
┌ Spent ──────┐ ┌ vs. previous ──┐ ┌ Daily average ┐ ┌ Recurring / mo. ┐
│ $3,946      │ │ ↓ −$312 (7.3%) │ │ $219          │ │ $2,481          │
└─────────────┘ └────────────────┘ └───────────────┘ └─────────────────┘
┌ By month ─────────────────────────────────────── ■ Food ■ Shopping ■ Rent … ■ Other ┐
│ $6,000 ┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈ │
│ $4,000 ┈┈ ▇ ┈┈ ▇ ┈┈ ▆ ┈┈ ▇ ┈┈ █ ┈┈ ▇ ┈┈ ▆ ┈┈ ▇ ┈┈ ▇ ┈┈ █ ┈┈ ▇ ┈┈ ▅  (12 stacked columns) │
│     $0 ── Dec ─ Jan ’26 ─ Feb ─ Mar ─ … ─ Nov ──────────────────────────────────── │
└─────────────────────────────────────────────────────────────────── span 12 ───────┘
┌ Categories ──────────── this period ┐ ┌ Top merchants ─────────────────────────┐
│ ● Rent & utilities ████████ $2,234  │ │ Alder Street Apts  ████████   $2,150  │
│   ↑ +$12 vs. prev.           56.6%  │ │ Corner Market      ███          $412  │
│ ● Food & drink     ███        $742  │ │ Luna Trattoria     █            $186  │
│ ● Shopping         ██         $418  │ │ …                         (top 10)    │
└──────────────────────── span 6 ─────┘ └──────────────────────────── span 6 ────┘
┌ Recurring ───────────────────────────────────────────────── $2,481 per month ┐
│ Name              Cadence   Last       Next       Amount      Monthly equiv.  │
│ Rent              Monthly   Nov 1      Dec 1      −$2,150.00      $2,150.00   │
│ Streamly          Monthly   Oct 22     Nov 22       −$15.99          $15.99   │
└───────────────────────────────────────────────────────────── span 12 ─────────┘
```

| Data | Chart | Why |
|---|---|---|
| Categories over time | **Stacked columns**, one per month (12 months; weeks when the range is ≤ 90 days). Segments: the five largest of the fixed-colour categories over the range + Other. Stack order = slot order, the same in every column. | The total per month is the main read (column height); composition is the second read. Lines for 6+ categories turn to spaghetti; stacked areas distort every layer but the bottom one. |
| Categories in the period | **Ranked horizontal bars**, all in one colour (`--chart-1`), largest first, value and share at the row end, change versus previous period underneath. A category dot before the name ties it to the stacked chart. | Comparing magnitudes across many (up to 13) categories. Bars on a shared baseline compare far better than donut slices, and 13 slices is past any colour cap. |
| Top merchants | Ranked horizontal bars, one colour, top 10 | Same reason. No categorical colour: merchants have no stable identity colour. |
| Recurring | Table | Mixed text, dates and amounts — lookup. |

Transfers and income are excluded from every number on this page; a caption under the filter bar says so: "Excludes transfers between your accounts."

### 5.4 Investments (v0.2)

**Purpose:** what is held, how it is split, how it has moved.

```
Investments                                          [1Y ▾]  [All accounts ▾]
┌ Portfolio value ─────────────────────── span 8 ┐ ┌ Total gain ─────┐ ┌ Cost basis ─┐
│ $269,060   ↑ +$21,480 (8.7%) past year         │ │ ↑ +$41,212      │ │ $227,848    │
│  (line + area wash, same component as          │ │ +18.1%          │ │             │
│   net worth)                                   │ └────────── span 2 ┘ └───── span 2 ┘
└────────────────────────────────────────────────┘
┌ Allocation ──────────────────────── [Asset class | Account] ───────── span 12 ┐
│ ┌──────────────────────┬───────────────┬─────────┬──────┬───┐                 │
│ │ 46%                  │ 28%           │ 14%     │ 8%   │   │   28px tall     │
│ └──────────────────────┴───────────────┴─────────┴──────┴───┘                 │
│ ■ Stocks $123,768   ■ ETFs $75,337   ■ Mutual funds $37,668   ■ Bonds $21,525 │
│ ■ Cash $10,762                                                                │
└───────────────────────────────────────────────────────────────────────────────┘
┌ Positions ────────────────────────────────────────────────────────────────────┐
│ Name                Account    Qty      Price      Value       Gain/loss  % port│
│ VTSX  Total Market  Roth IRA   212.4    $187.44  $39,812.26  +$6,204 (18.5%) 14.8%│
│ …                                                                             │
└───────────────────────────────────────────────────────────────────────────────┘
```

| Data | Chart | Why |
|---|---|---|
| Portfolio value over time | Line + area wash (the net-worth component) | One quantity over time. |
| Allocation by asset class or account | **Tall segmented bar** (section 6), ≤ 6 parts | See the justification in section 6. |
| Allocation by security | No chart: the `% port` column in the positions table with a 4px inline bar in each cell, sorted descending | Dozens of holdings exceed any colour budget; a sorted column is the honest form. |
| Positions | Table, default sort by value descending. Gain/loss coloured (`--positive`/`--negative`) with sign — this is the one table where colour per row is right, because every cell is a delta. | Lookup and ranking. |

- Missing cost basis (common from Plaid): gain/loss shows `—` and totals carry "Excludes 3 positions without cost basis."
- Under 600px the positions table keeps Name, Value, Gain/loss and scrolls horizontally for the rest, first column pinned.

### 5.5 Settings

**Purpose:** connections in, connections out, and deployment health. One column, max-width 720px, stacked cards in this order.

```
Settings
┌ Setup ─────────────────────────────────────────────── 4 of 5 done ┐  (hidden when
│ ✓ Signed in as owner     ✓ Plaid keys     ✓ Encryption key        │   complete; see 5.8)
│ ● Enable the OAuth server in Supabase            [Open Supabase ↗]│
└───────────────────────────────────────────────────────────────────┘
┌ Accounts ──────────────────────────────────── [+ Connect account] ┐
│ [NB] Northwind Bank          2 accounts   ● Synced 12 min ago  ⋯  │
│ [HC] Harbor Credit Union     1 account    ⚠ Sign-in required      │
│                                           [Reconnect]          ⋯  │
└───────────────────────────────────────────────────────────────────┘
┌ AI access (MCP) ──────────────────────────────────────────────────┐
│ Server URL   https://ledger.example.com/api/mcp          [Copy]   │
│ Connected clients                                                 │
│ Claude            connected Nov 2 · last used 3 h ago    [Revoke] │
│ Claude Code       connected Oct 14 · last used Nov 9     [Revoke] │
│ How to connect ›                                                  │
└───────────────────────────────────────────────────────────────────┘
┌ Deployment ───────────────────────────────────────────────────────┐
│ Plaid environment   Production                                    │
│ Daily sync          Last ran today at 6:00 AM · succeeded         │
│ Webhooks            Last received 12 min ago                      │
│ Appearance          [System | Light | Dark]                       │
│ Signed in as        owner@example.com                  [Sign out] │
└───────────────────────────────────────────────────────────────────┘
```

- `⋯` menu per institution: Sync now · Reconnect · Remove. **Remove** opens a confirm dialog that states the consequence ("Removes Harbor Credit Union and its 1 account. 842 transactions and balance history will be deleted.") with a danger button labelled `Remove institution`, never "OK".
- **Revoke** is immediate with an undo-less confirm dialog; the row disappears and a toast confirms.
- The MCP URL is a read-only input in `--font-mono` with a Copy button that flips to "Copied" for 2 seconds.
- Deployment rows are a two-column definition list (label 160px, value), 40px rows.

### 5.6 Login

```
                ┌──────────────────────────────┐
                │ ▣ OpenBursar                │   card 360px, padding 32px,
                │                              │   centred, 20vh from top
                │ Sign in                      │
                │ We'll email you a link.      │
                │ Email                        │
                │ [ you@example.com          ] │
                │ [        Email me a link   ] │   primary, full width, 36px
                └──────────────────────────────┘
                 This is a private deployment.       12px, --text-2
```

- After submit, the card swaps to: "Check your email. We sent a sign-in link to **a@b.com**. It expires in 10 minutes." + a 6-digit code field (`inputmode="numeric" autocomplete="one-time-code"`) + "Use a different email".
- Not on the owner list: do **not** reveal it. Show the same "Check your email" state (no account enumeration).
- Errors appear inline under the field, 12px, `--negative`, with an icon.

### 5.7 OAuth consent — "Allow ⟨client⟩ to read your finances?"

**Purpose:** the one moment the owner grants an outside program access. It must be unambiguous about who is asking and what they get. No app shell, no navigation.

```
            ┌──────────────────────────────────────────────┐
            │ ▣ OpenBursar                                │   card 440px, padding 32px
            │                                              │
            │ Allow Claude to read your finances?          │   20/28, 600
            │                                              │
            │ ┌──────────────────────────────────────────┐ │
            │ │ Claude                                   │ │   client block, --surface-2
            │ │ Will return to  claude.ai                │ │   host in mono, 600
            │ │ This name is chosen by the app and is    │ │
            │ │ not verified. Check the address above.   │ │
            │ └──────────────────────────────────────────┘ │
            │ It will be able to                           │
            │  ✓ See balances, transactions and holdings   │
            │  ✓ Ask for a fresh sync from your banks      │
            │ It will not be able to                       │
            │  ✕ Move money or make payments               │
            │  ✕ Add, change or remove bank connections    │
            │                                              │
            │ Signed in as owner@example.com               │
            │ [      Deny      ]  [       Allow        ]   │   equal width, 36px
            │ You can revoke access any time in Settings.  │
            └──────────────────────────────────────────────┘
```

- **Show the redirect host prominently.** With Dynamic Client Registration anyone can register a client called "Claude"; the redirect URI's host is the only trustworthy identifier on this screen. Render the registrable domain in mono 600; if the redirect is `localhost` / loopback, say "an app on this computer". If the host is not HTTPS and not loopback, add a warning banner inside the card.
- Buttons: Deny (secondary) left, Allow (primary) right, equal width. **Nothing is autofocused**; Enter does not submit. Both are real form posts — works without JavaScript.
- The ✓ and ✕ lists use neutral ink with icons; no green/red (this is description, not status).
- Expired or unknown `authorization_id`: same card, title "This request has expired", body "Go back to the app and try connecting again.", no buttons.
- Not signed in: redirect to Login, then back here.

### 5.8 First-run setup checklist

Shown as the **entire Overview** until an account is connected, and as the top card in Settings until every required step is done.

```
Welcome to OpenBursar
Three things left before your dashboard has data.

┌──────────────────────────────────────────────────────────────────┐
│ ✓  Sign in as an owner                          owner@example.com │
│ ✓  Plaid keys                                        Production   │
│ ●  Encryption key                                                 │
│    Add TOKEN_ENC_KEY to your Vercel project, then redeploy.       │
│    ┌─────────────────────────────────────────────────┐            │
│    │ openssl rand -base64 32                  [Copy] │            │
│    └─────────────────────────────────────────────────┘            │
│    [Open Vercel settings ↗]                                       │
│ ○  Connect your first account            needs the encryption key │
│ ○  Enable AI access                                     Optional  │
└──────────────────────────────────────────────────────────────────┘
```

| Step state | Marker | Row |
|---|---|---|
| Done | 16px check in a filled `--positive` circle | One line, `--text-2`, value at right |
| Current (first not-done required step) | 16px ring in `--accent` with a centre dot | Expanded: explanation, command block, one primary action |
| Blocked | hollow ring `--border-strong` | One line, `--text-3`, reason at right |
| Optional | hollow ring | One line, `Optional` badge |
| Failed check | warning triangle `--warning` | Expanded, with the exact error text in mono |

- Exactly one step is expanded and exactly one primary button is visible at a time.
- Each check is computed on the server on every render (env var present? Supabase OAuth metadata reachable? any Plaid item?). No "mark as done" buttons.
- Command blocks: `--surface-2`, mono 13px, 8px 12px padding, Copy button at right.
- External links carry `↗` and open in a new tab.

### 5.9 Empty states (before any account is connected, and beyond)

Rule: **an empty state is one sentence of fact, one sentence of what will appear, and at most one action.** No illustrations, no sample data, no greyed-out fake charts. Render inside the normal page layout so the shell and title still orient the user.

```
┌──────────────────────────────────────────────┐
│                                              │   card, 48px vertical padding,
│        No transactions yet                   │   centred, max-width 360px text
│   Connect a bank or card and your last two   │   title 14/600, body 13px --text-2
│   years of transactions will appear here.    │
│            [ Connect account ]               │   primary, 32px
└──────────────────────────────────────────────┘
```

| Where | Title | Body | Action |
|---|---|---|---|
| Overview, no accounts | (the setup checklist, 5.8) | | |
| Transactions, no accounts | No transactions yet | Connect a bank or card and your recent transactions will appear here. | Connect account |
| Transactions, filters match nothing | No transactions match these filters | — | Clear filters (secondary) |
| Spending, no accounts | Nothing to add up yet | Spending is calculated from your connected accounts. | Connect account |
| Spending, under one month of data | (page renders; comparison tiles show `—` with "Needs a full month of history") | | |
| Investments, no investment accounts | No investment accounts connected | Connect a brokerage or retirement account to see holdings and allocation. | Connect account |
| Settings → connected clients, none | No AI clients connected | Add the server URL above as a custom connector. | How to connect › |
| First sync in progress | Importing from Northwind Bank… | This usually takes under a minute. The page updates when it is done. | (spinner, no action) |

"First sync in progress" is the only state that polls: a small client component calls `router.refresh()` every 4 seconds until the sync lease clears.

---

## 6. Component inventory

All sizes in px. Every interactive component has rest / hover / focus-visible / active / disabled states; focus is always the ring from section 8.

### Stat tile
```
┌──────────────────────────────┐
│ Cash                         │  label   12/16, 500, --text-2
│ $18,420              ⌇⌇⌇⌇•   │  value   22/28, 600 · sparkline 72×24, bottom-aligned
│ ↑ +$1,204 past 30 days       │  delta   12/16, 500, coloured + arrow · period --text-2
└──────────────────────────────┘
```
- Card, padding 12px 16px. Props: `label`, `value`, `delta?: { text, tone: 'positive'|'negative'|'neutral' }`, `period?`, `series?: number[]`.
- The delta always names its comparison period. No delta available → omit the line, do not print `+$0`.
- Four per row ≥ 860px, 2 × 2 below; sparkline hidden under 600px.

### Account list row
```
[NB]  Everyday Checking                          $4,286.03
      Northwind Bank ••4821
```
- 48px min height, padding 6px 16px, gap 12px. Whole row is a link to Transactions filtered to that account; hover `--surface-2`.
- Monogram tile 28×28, radius 6, `--surface-2` with border, two letters 10/600 `--text-2`.
- Name 13/500; sub-line 12px `--text-2`: institution + mask (`••` + last 4, tabular).
- Balance 13/500 tabular, right-aligned.
- Group header row: 12/500 `--text-2`, group name left, subtotal right, padding 10px 16px 4px; hairline between groups.
- Error variant: `Reconnect needed` warning badge after the name; balance drops to `--text-2`.

### Transaction table / row
- `<table>` with `<thead>` sticky at top (background `--surface`, bottom border `--border`, header text 12/500 `--text-2`, 36px tall).
- Rows 40px, 13px, hairline dividers, hover `--surface-2`. Cell padding 0 12px; first and last cells 16px outer padding.
- Amount column right-aligned, 500, tabular; formatting and colour per section 3.
- Description cell: merchant name (fall back to the raw description), single line, ellipsis. `Pending` outline badge inline after it.
- Sort header: link with a 12px chevron; `aria-sort="descending"` on the active column.
- Phone variant (list): two lines per row (merchant + amount / category chip · account), 56px, grouped under sticky day headers (12/500, `--bg` background, day total at right).
- Compact variant (Overview "Recent transactions"): date 44px · merchant · chip · amount, 40px rows, no header.

### Category chip
- Inline: 8px dot + label, gap 6px, 12/16, label in `--text-2`. **No pill background** — in a 50-row table, 50 coloured pills are noise.
- Dot colour = the category's fixed slot; categories in "Other" use `--chart-other`; income and transfers use a hollow ring (1.5px inset `--chart-other`).
- As a filter value or legend entry it may sit in a 24px pill with `--surface-2` background.

### Chart card
```
┌──────────────────────────────────────────────────────┐
│ Label (12/500 --text-2)              [range control] │
│ $284,913  (hero or figure)                           │
│ ↑ +$3,412 (1.2%) past 30 days                        │
│ ─ Series A   ─ Series B        (legend, ≥ 2 series)  │
│ ┌ plot ────────────────────────────────────────────┐ │
│ └──────────────────────────────────────────────────┘ │
│ footer: split figures or a "View …" link    [Table]  │
└──────────────────────────────────────────────────────┘
```
- Card padding 16px; 12px between header, legend, plot, footer.
- The headline number and delta sit **above** the plot — the chart supports the number, not the other way round.
- Plot heights: 220px primary, 168px secondary, 280px for the stacked-column chart. The height excludes the x-axis band (16px + 6px gap), which the card grows to include.
- A "View as table" toggle in the footer swaps the plot for a `<table>` of the same data (a `<details>` element in v0.1).
- No per-card filters other than the range presets on time-series cards.

### Sparkline
- Inline SVG 72×24 (64×20 inside table cells), `aria-hidden`, 30 points.
- 1.5px line in `--chart-other`, round joins; last point a 2.5px-radius dot in `--chart-1` with a 1.5px surface-colour stroke. No fill, axes or tooltip.
- Scaled to its own min/max — it shows shape only, which is why the tile's delta carries the magnitude.

### Allocation: tall segmented bar (not a donut)
```
┌──────────────────────┬───────────────┬─────────┬──────┬───┐
│ 46%                  │ 28%           │ 14%     │ 8%   │   │
└──────────────────────┴───────────────┴─────────┴──────┴───┘
■ Stocks $123,768   ■ ETFs $75,337   ■ Mutual funds $37,668   ■ Bonds $21,525   ■ Cash $10,762
```
- 28px tall; segments are `flex` children with `flex-grow` = value, 2px gaps in the surface colour, each segment radius 4px.
- Share printed inside at the leading edge (11/500; white, or `#0b0b0b` on the yellow slot) only when the segment is wider than ~40px — decide on the server from the share (hide below 6%). A segment never clips its label.
- Legend beneath: swatch 8×8 radius 2 + name (`--text-2`) + amount (`--text`, tabular), wrapping, in bar order. Hover or focus on a segment shows name, amount, share.
- At most 6 segments; the tail folds into Other.
- A **thin** variant (8px, fully rounded, no text) sits above any list that already prints each part's name and amount.

**Why a bar and not a donut:** (1) people compare lengths more accurately than angles or arcs, and allocation questions are comparisons ("is cash bigger than bonds?"); (2) a bar uses the card's full width at 28px of height, where a donut needs a ~180px square plus a legend and wastes its centre; (3) it reads identically at 375px; (4) it is five `<div>`s with percentages — no arc maths, no SVG, trivially server-rendered; (5) labels sit inside the marks instead of on leader lines. A donut would only win on familiarity.

### Date-range picker
- Trigger: a 32px secondary button showing the current range (`Last 30 days ▾` or `Nov 1 – 18`).
- Popover 240px, `--shadow-overlay`, radius 10, padding 4px. A list of presets as 32px rows: This month · Last month · Last 30 days · Last 90 days · This year · Last 12 months · All time. The selected row has a 16px check at the right; hover is `--surface-2`.
- Below a hairline: "Custom range" with two native `<input type="date">` fields and an Apply button. **No custom calendar grid** — the native control is accessible, localised and free.
- Every preset is a plain link that sets `?from=&to=` (or `?range=`); the popover is a `<details>`/popover-API element, so it works without client state.
- Phone: the popover becomes a bottom sheet (full width, 16px padding, 44px rows).

### Filter bar
- One row above the content it scopes, never inside a card. Order: search (flex, max 320px) · date range · account · category · direction segmented control (All / Money out / Money in) · `Clear filters` text button at the far right, shown only when a filter is active.
- Controls 32px tall, 8px gap, wrapping.
- An active filter's trigger shows its value and gets `--accent-soft` background + `--accent` text, so the active set is visible at a glance.
- Account and category are multi-select popovers: a checkbox list (max-height 320px, scroll), with a filter-as-you-type field when there are more than 8 options.
- It is a `<form method="get">`: works without JavaScript; with JavaScript, search debounces 300ms and calls `router.replace`.
- Under 600px: search stays; everything else moves into a "Filters (2)" button that opens a bottom sheet.
- While the server re-renders, keep the old rows on screen at 60% opacity (`useTransition`); no skeleton flash.

### Sync-status indicator

Replaced by the masthead status line in section 4 (Statement B): a 6px square plus text, with clock times in the household timezone. It takes the place of the sidebar-footer design that stood here.

### Connection-error banner
```
⚠  Harbor Credit Union needs you to sign in again.  Its balance was last   [Reconnect]
   updated Nov 14. Everything else is current.
```
- Full content width, above the grid. Padding 10px 12px, radius 10, background `--warning-soft`, 1px border of `--warning` at 28% (`color-mix`), icon in `--warning`, text in `--text` with the detail sentence in `--text-2`.
- First sentence bold: who and what. Second sentence: the consequence and what is unaffected. One action button (secondary, 28px) that opens Plaid Link in update mode.
- Warning (amber), not red: the data is stale, not lost. Red (`--negative-soft`) is only for "sync is failing for every account" or a configuration error.
- Several broken items: one banner, "2 connections need attention", action `Review` → Settings.
- Not dismissible — it leaves when the problem does. `role="status"`.

### Buttons

| Variant | Rest | Hover | Use |
|---|---|---|---|
| Primary | `--accent-solid` fill, `--on-accent` text | `--accent-hover` fill | One per view at most: Connect account, Allow, Email me a link |
| Secondary | `--surface` fill, 1px `--border-strong`, `--text` | `--surface-2` fill | Default |
| Ghost | transparent, `--text-2` | `--surface-2`, `--text` | Toolbar and icon buttons, `⋯` menus |
| Danger | `--surface` fill, 1px `--negative`, `--negative` text; **solid** `--negative` fill + white inside confirm dialogs | `--negative-soft` | Remove, Revoke |
| Link | `--accent` text, no chrome, 12–13/500 | `--accent-hover`, underline | "View all ›", "Clear filters" |

- Heights: 32 default, 28 small (inside banners and rows), 36 on auth and consent cards. Padding 0 12px. Radius 6. Label 13/500. Optional 16px leading icon, gap 6px.
- Active: `transform: translateY(0.5px)`, no scale. Disabled: 50% opacity, `cursor: not-allowed`. Loading: label swapped for a 14px spinner at fixed width, `aria-busy`.
- Icon-only buttons are 32×32 and need an `aria-label`.
- Touch targets under `pointer: coarse` are at least 44px tall (extend with padding, not height).

### Inputs
- 32px tall (36 on auth cards), padding 0 10px, radius 6, `--surface` fill, 1px `--border-strong`, text 13px (16px under `pointer: coarse`), placeholder `--text-3`.
- Hover: border `--text-2`. Focus: border `--accent` + the standard ring. Invalid: border `--negative`, with a 12px message below (icon + text) referenced by `aria-describedby`.
- Label above the field: 12/500 `--text`, 4px gap. Help text below: 12px `--text-2`. No floating labels.
- Search input: 16px magnifier inset left (padding-left 32px); a clear `×` button appears when it has a value.
- Checkbox 16×16, radius 4; checked = `--accent-solid` fill with a white check.
- Segmented control: track `--surface-2`, 2px padding, radius 6; buttons 24px tall, 12/500; the selected one is a `--surface` thumb with a 1px `--border` ring. `aria-pressed` buttons for filters; links with `aria-current` when they navigate.
- Read-only code field (MCP URL, commands): mono 13px on `--surface-2`, no border, Copy button attached at right.

### Toast
- Bottom-right, 24px from the edges (≥ 1024px); bottom-centre, 12px above the tab bar on phones. Width 320px (phone: full width minus 32px).
- `--surface` fill, 1px `--border`, `--shadow-overlay`, radius 10, padding 12px. 16px status icon + 13px message + optional action link + close button.
- Success and info: auto-dismiss after 5s, timer paused on hover and focus, `role="status"`. Errors: stay until dismissed, `role="alert"`.
- At most 3 stacked, 8px apart, newest at the bottom.
- Motion: 180ms fade + 8px rise; fade only under reduced motion.
- For confirming completed actions only ("Access revoked for Claude Code", "Sync started"). Anything the user must act on is a banner or inline error.

### Also needed (small)
- **Badge:** 20px tall, padding 0 6px, radius 4, 11/500. Variants: outline (1px `--border-strong`, `--text-2`), warning (`--warning-soft`/`--warning`), positive, negative, neutral (`--surface-2`).
- **Dialog:** native `<dialog>`, 400px, radius 10, padding 24px, `--shadow-overlay`, backdrop `rgba(0,0,0,.4)`. Title 14/600, body 13px, actions right-aligned (Cancel, then the action).
- **Menu / popover:** `--surface`, 1px `--border`, `--shadow-overlay`, radius 10, padding 4px; items 32px, 13px, radius 6, hover `--surface-2`.
- **Tooltip (chart):** see section 7.
- **Skeleton:** only for the first load of a route (`loading.tsx`): blocks of `--surface-2` at the final dimensions, no shimmer.

---

## 7. Charts

### Recommendation: hand-rolled, server-rendered SVG and CSS. No chart library.

The app needs four chart forms (line/area, two-line comparison, stacked columns, ranked bars) plus sparklines and a segmented bar. Recharts, visx, Chart.js and friends all need client components and ship 50–150 kB to draw them. Instead:

- `lib/charts/scale.ts` — `linear(domain, range)`, `niceTicks(min, max, count)`, `timeTicks(from, to)`. About 80 lines, no dependency. (If you would rather not write tick logic, `d3-scale` + `d3-array` are pure functions that run fine in server components; do not add `d3-shape`, a polyline needs no library.)
- `lib/charts/path.ts` — `linePath(points)`, `areaPath(points)`.
- Components are **server components** that take data and return markup. No `'use client'`, no `ResizeObserver`, no hydration.
- **One client island**, `ChartHover` (~60 lines; the script at the bottom of the mockup is a working draft): it reads a `data-chart` JSON attribute, finds the nearest x on `pointermove`, and positions a crosshair, a dot and a tooltip.

**The technique that makes server rendering responsive** (used in the mockup):

1. Draw lines and areas in an SVG with `viewBox="0 0 100 100"` and `preserveAspectRatio="none"`, stretched to the plot box with CSS. Coordinates are percentages, so the server never needs the pixel width.
2. Put `vector-effect: non-scaling-stroke` on every stroked element so a 2px line stays 2px however the box stretches.
3. Render **all text as HTML** positioned with `left`/`top` percentages over the plot (tick labels, direct labels, the tooltip). Text inside a stretched SVG would distort; HTML text also gets the real font, wraps, and is selectable.
4. Render dots (end marker, hover marker) as absolutely positioned HTML elements for the same reason — a circle in a stretched viewBox becomes an ellipse.
5. Draw **bars as HTML**: a CSS grid of columns, each a flex column of segments with `height: N%`, `gap: 2px`, and a 4px radius on the top segment. Rounded corners and gaps then cost nothing.

### Mark rules

| Mark | Spec |
|---|---|
| Line | 2px, round joins and caps, **straight segments between points — no smoothing** (a curve invents values between days) |
| Comparison / reference line | 1.5px, `--chart-other`, solid |
| Area under a single line | The line's colour at 10% opacity. Only for single-series charts. |
| End marker | 8px dot in the series colour with a 2px ring in the surface colour |
| Column / bar | At most 24px thick; 4px radius on the data end, square at the baseline; the slot's leftover width stays empty |
| Stacked segments | 2px gap in the surface colour between segments; never an outline |
| Ranked horizontal bar | 8px thick, fully rounded, on a track-less row; value at the row end in text ink |

### Axes and gridlines

- **Y-axis:** 3–5 "nice" ticks. Labels at the left in a gutter sized by the widest label, 11px `--text-2`, tabular, vertically centred on their gridline. No axis line and no tick marks. No axis title — the card label names the measure.
- **Gridlines:** horizontal only, 1px solid `--chart-grid`. Never dashed, never vertical.
- **Baseline:** when the axis starts at zero, the zero line is `--chart-axis` (one step stronger). Bar and column charts **always** start at zero. Line charts of balances may use a non-zero floor, chosen as the nice tick below the minimum, and then no line is emphasised.
- **X-axis:** 4–7 labels, 11px `--text-2`, centred under their position; the first and last are edge-aligned when they sit at 0% and 100%. Months as `Mar`, the year on January. Under 600px drop every second label rather than rotating or shrinking.
- **One y-scale per chart.** Two measures with different units get two charts.
- **Legend:** required for two or more series — a row above the plot, 12px `--text-2`, with a 12×2px line key for lines or an 8×8 swatch for bars, in series order. With four or fewer series also label the line ends directly (11/500, `--text`). A single series needs no legend.
- **Direct labels are selective:** the end point, or the extreme. Never a value on every point or bar.

### Tooltip and hover

- **Lines:** a 1px vertical crosshair in `--chart-axis` snaps to the nearest data x anywhere in the plot; a hover dot marks the value. Users aim at a date, not at a 2px line.
- **Bars and segments:** the mark itself is the target (including its 2px gap); the hovered mark lightens ~8% (`filter: brightness(1.08)`).
- **Tooltip box:** `--surface`, 1px `--border`, `--shadow-overlay`, radius 6, padding 8px 10px, 12/16. First line the date in `--text-2`; then one row per series: 12×2 line key · series name in `--text-2` · value right-aligned in `--text` 600 tabular. One tooltip lists every series at that x.
- **Position:** 12px to the right of the crosshair, flipping to the left past 55% of the plot width; pinned near the top of the plot so it never covers the line being read. `pointer-events: none`.
- **Keyboard:** the figure is focusable (`tabindex="0"`); ←/→ step one point, Shift+←/→ seven, Home/End jump, Esc dismisses. Focus shows exactly what hover shows.
- **Touch:** `touch-action: pan-y` on the plot so horizontal drags scrub and vertical drags scroll the page.
- Series and merchant names come from bank data — insert them with `textContent`, never `innerHTML`.
- A tooltip is a convenience. Every value it shows is also in the "View as table" twin.
- No entrance animation on charts. Nothing draws in, grows or counts up.

---

## 8. Accessibility

**Contrast targets (all met by the tokens above; ratios listed in section 2):**

| Element | Target |
|---|---|
| Body and secondary text (`--text`, `--text-2`, `--text-3`) on `--surface` and `--bg` | ≥ 4.5:1 |
| Semantic text (`--positive`, `--negative`, `--warning`) on the surface and on its own soft background | ≥ 4.5:1 |
| Control outlines (`--border-strong`), focus ring, icons that carry meaning | ≥ 3:1 |
| Chart marks | ≥ 3:1 in dark mode. In light mode four slots fall short, so legend + gaps + table view are mandatory, not optional |
| Decorative hairlines (`--border`, `--chart-grid`) | exempt |

Re-check with a contrast tool whenever a token changes.

**Not colour alone:** every +/− has a sign; every delta has an arrow; every status has a shape and words; every chart series has a legend entry and a table row; pending has a text badge.

**Focus:** `:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; border-radius: 0; }` globally (ink in light mode, gold in dark); `outline-offset: -2px` on rows and other edge-to-edge targets so the ring is not clipped. Never remove an outline without replacing it. Focus order follows DOM order: a "Skip to content" link (visible on focus), then the masthead and nav row, then the page.

**Keyboard — transactions table:**
- v0.1 (rows are not interactive): a plain `<table>` with `<th scope="col">`. Sort headers, filters and pagination are ordinary links and form controls in tab order. Nothing else is needed, and adding `role="grid"` to a read-only table makes it worse for screen readers.
- v0.2 (rows open a detail drawer): roving tabindex — exactly one row is in the tab order.

| Key | Action |
|---|---|
| ↓ / ↑ or `j` / `k` | Next / previous row |
| Home / End | First / last row on the page |
| Enter or Space | Open the detail drawer |
| Esc | Close the drawer; focus returns to the row |
| `/` | Focus search |
| `[` / `]` | Previous / next page |

Single-letter shortcuts are ignored while focus is in an input, and listed in a "Keyboard shortcuts" dialog opened with `?`.

**Semantics:** one `<h1>` per page; card titles are `<h2>`; `<nav aria-label="Primary">`; current page marked with `aria-current="page"`; charts are `<figure role="img">` with an `aria-label` that states the takeaway ("Net worth over the past year, rising from $241,800 to $284,913"), plus the table twin; dates in `<time datetime>`; live regions only for toasts, the sync indicator and the error banner. Announce filter results with a polite live region: "1,284 results".

**Reduced motion:** the baseline is already nearly still — 120ms colour transitions and a 180ms fade for overlays. Under `prefers-reduced-motion: reduce`, set transitions and animations to none, replace the spinner with a static ring plus the word "Syncing…", and make toasts appear without movement. There is no parallax, count-up, chart draw-in or auto-playing motion to disable.

**Touch and zoom:** targets ≥ 44px tall on coarse pointers; the layout holds at 200% zoom and at 320px width (text wraps, tables scroll); do not set `maximum-scale` or `user-scalable=no`.

**Forced colours (Windows high contrast):** borders are real borders so cards and controls survive; add `forced-color-adjust: none` only to chart marks and category dots, and keep the legend.

---

## 9. Build order for v0.1

The v0.1 scope in `DESIGN.md` is Overview, Transactions, Settings, plus Login, consent and setup. Ordered so that each step leaves something shippable.

| # | Build | Notes | Rough effort |
|---|---|---|---|
| 1 | `tokens.css`, `base.css`, self-hosted Fraunces and Source Sans 3 (`@font-face`), theme cookie → `data-theme` | Copy from the mockup. Everything after this looks right by default. | 0.5 d |
| 2 | `lib/format.ts` + unit tests | `money`, `moneyWhole`, `moneyCompact`, `delta`, `percent`, `plainDate`, `relativeTime`, `dateRange`. The most reused code in the UI; test the minus sign, zero, foreign currency and the UTC date case. | 0.5 d |
| 3 | App shell: sidebar, tab bar, page header, icons | Static links to the five routes; Spending and Investments can render an "Arrives in v0.2" empty state. | 0.5 d |
| 4 | Primitives: Button, Input, Badge, Card, Banner, SegmentedControl, EmptyState | CSS Modules, no logic. | 1 d |
| 5 | Login + OAuth consent + expired-request state | Centred cards. These are the first screens anyone sees, and consent is the security-critical one — do them before charts. | 0.5 d |
| 6 | Setup checklist + per-page empty states + "first sync in progress" | This is what every new deployment looks like for its first ten minutes. | 1 d |
| 7 | Settings: accounts (connect / reconnect / remove), MCP URL + clients + revoke, deployment status, theme switch | Needs Dialog and Toast. | 1.5 d |
| 8 | Overview without charts: hero, deltas, stat tiles (no sparkline), account list, sync indicator, error banner, recent transactions | Already a useful dashboard. | 1 d |
| 9 | `lib/charts` + `LineChart` (server) + `ChartHover` (client) → net-worth chart, with the thin-history states | The one chart v0.1 really needs. | 1.5 d |
| 10 | Transactions: table, filter bar as a GET form, date-range picker, pagination, phone list | | 2 d |
| 11 | Polish: spending-pace chart, sparklines, upcoming bills, `loading.tsx` skeletons, "View as table" | Each is independent; cut any of them to ship. | 1.5 d |

**If time is short, stop after step 10.** Steps 1–6 are what make it look finished: consistent type, tabular numbers, correct minus signs, a real empty state and one accent colour do more for perceived quality than any chart.

**v0.2:** StackedColumns, RankedBars, SegmentedBar; the Spending and Investments pages; the transaction detail drawer with table keyboard navigation; multi-select filters.

**Polish checklist before tagging v0.1**
- [ ] Every number on screen goes through `lib/format.ts`; grep for `toFixed` and `toLocaleString` in components returns nothing.
- [ ] No hex colours outside `tokens.css`.
- [ ] Each page checked at 375, 768, 1280 px, in light and dark, with zero accounts, one account, and a broken connection.
- [ ] Keyboard-only pass: sign in → connect → consent → revoke, with the focus ring visible at every step.
- [ ] Consent screen shows the redirect host and submits without JavaScript.

---

## 10. Open questions for the engineer

1. **Typical spending:** this spec defines it as the mean cumulative spend by day-of-month over the last three full calendar months. Does the `agent.*` view behind the MCP `overview` tool use the same definition? The dashboard and the agent must agree.
2. **Base currency and multi-currency totals:** excluded with a footnote in v0.1. Is a base-currency setting worth adding to `fin` now?
3. **Connected-client metadata:** the consent screen and Settings want client name, redirect host, connected-at and last-used-at. Confirm which of these Supabase's OAuth server exposes.
4. **Category colours** depend on Plaid's primary category names; verify the enum values in the table in section 2 against the current taxonomy.
5. **Liability balances** are shown negative here (so the accounts column sums to net worth). Confirm the snapshot tables store them with that sign, or flip it in the query layer rather than in components.
