# OpenBursar — UI design spec

Status: proposal for v0.1 / v0.2. Companion to `DESIGN.md`.

**Changing now:** the app is moving to the Statement style (a masthead and ruled columns instead of the sidebar and cards), one PR at a time. Sections 2, 3, 4, 5.1 (Overview), 5.2 (Transactions), 5.3 (Spending), 5.4 (Investments), 6, 7 and 8 match the code on `main` through Statement C ([PR #16](https://github.com/openbursar/openbursar/pull/16)), Statement D1 ([PR #23](https://github.com/openbursar/openbursar/pull/23)), Statement D2 ([PR #39](https://github.com/openbursar/openbursar/pull/39)) and Statement E ([PR #44](https://github.com/openbursar/openbursar/pull/44)). Section 1, sections 5.5–5.9, and section 9 still describe the earlier cards layout and will be rewritten as the remaining Statement PRs land.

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
- **Accent** (`--accent`, `--accent-hover`, `--accent-solid`, `--accent-solid-hover`, `--accent-soft`, `--on-accent`) is the Regalia purple, used only for interaction (links, active nav/range underlines, focus, selection, primary buttons). `--accent-solid-hover` is the hover/active fill for primary buttons (added in Statement C, [PR #16](https://github.com/openbursar/openbursar/pull/16)).
- **Semantic pairs** (`--positive`, `--negative`, `--warning`, each with a `-soft` background, plus `--on-negative`) colour text, icons and solid danger buttons only. In dark mode `--on-negative` is `#1c0f2b` so text on `--negative` stays above 7:1 contrast.
- **New in Regalia:**
  - `--gold`, `--gold-text`, `--gold-soft`, `--on-gold`: the accent for something the owner should act on, such as unreviewed or uncategorized transactions. Never a status colour. `--gold-text` is the variant that is readable as text; `--gold` alone is too light for text on the light page.
  - `--info`, `--info-soft`: teal, for neutral information.
  - `--warning-mark`: the warning colour for non-text marks, such as the left rule of a notice or the underline on `.badge-warn`. Text and icons keep `--warning`.
- **Statement structure** (added by Statement A [PR #9](https://github.com/openbursar/openbursar/pull/9), C [PR #16](https://github.com/openbursar/openbursar/pull/16) and D1 [PR #23](https://github.com/openbursar/openbursar/pull/23)). The Statement style builds pages from rules and type instead of cards:
  - `--rs`: the strong rule, under a masthead, table headers, group headers or above a hero section or total. Ink in light mode, gold in dark.
  - `--hair`, `--hair-2`: hairline rules between rows and sections (`--hair`) and between columns or gridlines (`--hair-2`, a little stronger).
  - `--ps`: the "printed shadow" colour. `--shadow-overlay` is a hard 3px offset in this colour, used only on things that float (popover, tooltip, toast, dialog).
  - `--sel`: the background of a selected or hovered row, a light tint of the accent.
  - `--focus`: the focus ring, ink in light mode and gold in dark. Every `:focus-visible` element gets a 2px outline in this colour, 2px out, square.
  - `--toast-icon`: icon colour inside the inverted-ink toast (`--gold` in light mode, `#775300` in dark so it stays readable on the light-ink dark-theme toast).
  - `--chart-in`: income bar colour in `ColumnChart` (`var(--positive)` in both themes).
- **Shape:** `--r-sm`, `--r-md` and `--r-lg` are all 0, so corners are square. `--r-full` (999px) is unchanged.
- **Charts** (`--chart-1` … `--chart-8`, `--chart-other`, `--chart-grid`, `--chart-axis`, `--chart-in`): chart and category colours only fill marks (never interactive chrome). See the chart palette below.

```css
:root, [data-theme="light"] {
  color-scheme: light;
  --bg:#f7f4fb; --surface:#ffffff; --surface-2:#f3eef9; --surface-3:#eae2f3;
  --border:#e1dbea; --border-strong:#8c809a;
  --text:#20142d; --text-2:#5b4f69; --text-3:#6f637c;
  --accent:#8035bb; --accent-hover:#662298; --accent-solid:#662298; --accent-solid-hover:#4c1573; --accent-soft:#f2e8fd; --on-accent:#ffffff;
  --positive:#016d3c; --positive-soft:#d8f8e2;
  --negative:#b71824; --on-negative:#ffffff; --negative-soft:#fee9e8;
  --warning:#925003; --warning-soft:#feecce;
  --gold:#daa932; --gold-text:#775300; --gold-soft:#fbeec9; --on-gold:#20142d;
  --info:#007176; --info-soft:#d8f5f6; --warning-mark:#e78c08;
  --chart-1:#8a45c6; --chart-2:#f47230; --chart-3:#00b894; --chart-4:#f2a600;
  --chart-5:#ee7fac; --chart-6:#008a17; --chart-7:#257de0; --chart-8:#ec4647;
  --chart-other:#a79db3; --chart-grid:#ece6f3; --chart-axis:#cfc6da; --chart-in:var(--positive);
  --rs:var(--text); --hair:color-mix(in srgb, var(--border-strong) 38%, var(--bg)); --hair-2:color-mix(in srgb, var(--border-strong) 70%, var(--bg));
  --ps:var(--text); --sel:color-mix(in srgb, var(--accent) 8%, var(--bg)); --focus:var(--text);
  --shadow-overlay:3px 3px 0 var(--ps); --toast-icon:var(--gold);
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    color-scheme: dark;
    --bg:#120a1a; --surface:#1d1228; --surface-2:#281a35; --surface-3:#352545;
    --border:#372946; --border-strong:#735e89;
    --text:#f1ecf7; --text-2:#baaec9; --text-3:#9c8fac;
    --accent:#b987eb; --accent-hover:#d1b0f4; --accent-solid:#9a56d4; --accent-solid-hover:#8a45c6; --accent-soft:#3a1c54; --on-accent:#ffffff;
    --positive:#61da92; --positive-soft:#0f2e1b;
    --negative:#fb817f; --on-negative:#1c0f2b; --negative-soft:#451819;
    --warning:#fab45f; --warning-soft:#3b260c;
    --gold:#e7bf57; --gold-text:#ebc669; --gold-soft:#392c0c; --on-gold:#1c0f2b;
    --info:#6bcac9; --info-soft:#042f32; --warning-mark:#f8a13f;
    --chart-1:#a871e6; --chart-2:#e76624; --chart-3:#00a888; --chart-4:#d28e05;
    --chart-5:#e24d8b; --chart-6:#0aac23; --chart-7:#338ced; --chart-8:#eb6263;
    --chart-other:#6f6280; --chart-grid:#2a1c38; --chart-axis:#4a3a5c; --chart-in:var(--positive);
    --rs:var(--gold); --hair:color-mix(in srgb, var(--border-strong) 48%, var(--bg)); --hair-2:var(--border-strong);
    --ps:color-mix(in srgb, #000 60%, var(--bg)); --sel:color-mix(in srgb, var(--accent) 14%, var(--bg)); --focus:var(--gold);
    --shadow-overlay:3px 3px 0 var(--ps); --toast-icon:#775300;
  }
}
[data-theme="dark"] {
  color-scheme: dark;
  --bg:#120a1a; --surface:#1d1228; --surface-2:#281a35; --surface-3:#352545;
  --border:#372946; --border-strong:#735e89;
  --text:#f1ecf7; --text-2:#baaec9; --text-3:#9c8fac;
  --accent:#b987eb; --accent-hover:#d1b0f4; --accent-solid:#9a56d4; --accent-solid-hover:#8a45c6; --accent-soft:#3a1c54; --on-accent:#ffffff;
  --positive:#61da92; --positive-soft:#0f2e1b;
  --negative:#fb817f; --on-negative:#1c0f2b; --negative-soft:#451819;
  --warning:#fab45f; --warning-soft:#3b260c;
  --gold:#e7bf57; --gold-text:#ebc669; --gold-soft:#392c0c; --on-gold:#1c0f2b;
  --info:#6bcac9; --info-soft:#042f32; --warning-mark:#f8a13f;
  --chart-1:#a871e6; --chart-2:#e76624; --chart-3:#00a888; --chart-4:#d28e05;
  --chart-5:#e24d8b; --chart-6:#0aac23; --chart-7:#338ced; --chart-8:#eb6263;
  --chart-other:#6f6280; --chart-grid:#2a1c38; --chart-axis:#4a3a5c; --chart-in:var(--positive);
  --rs:var(--gold); --hair:color-mix(in srgb, var(--border-strong) 48%, var(--bg)); --hair-2:var(--border-strong);
  --ps:color-mix(in srgb, #000 60%, var(--bg)); --sel:color-mix(in srgb, var(--accent) 14%, var(--bg)); --focus:var(--gold);
  --shadow-overlay:3px 3px 0 var(--ps); --toast-icon:#775300;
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

Fonts: **Fraunces** for display (`--font-display`: page titles, display figures, deltas and empty states) and **Source Sans 3** for everything else (`--font-sans`). Both are self-hosted from `public/fonts` (Latin subset, OFL 1.1, licence files beside them), declared with `@font-face` at the top of `src/client/globals.css`, and the two upright files (Fraunces roman, Source Sans 3) are preloaded in `src/web/layout.tsx`. No request goes to a font CDN. If a font fails to load, the stacks fall back to system serif and sans faces.

This table mirrors `src/client/globals.css` through Statement D1 ([PR #23](https://github.com/openbursar/openbursar/pull/23)).

| Token / class | Size / line | Weight / style | Use |
|---|---|---|---|
| `.hero`, `.hero-fig` | `clamp(44px, 9vw, 84px)` / `1` (`.is-7`: `clamp(40px, 7.5vw, 72px)`; `.is-long`/`.is-8`: `clamp(36px, 6.5vw, 60px)`) | Fraunces 400, −0.012em, `opsz` 144, `tabular-nums lining-nums` | Primary headline number (Net worth, Portfolio value). One per page. |
| `.figure` | 32 / 1.15 | Fraunces 400, −0.02em, `opsz` 48, `tabular-nums lining-nums` | Secondary section headline number (e.g. Spending this month) |
| `.figs dd`, `.tile-value` | 30 / 1.15 (28px in `.figs.n4`/`.tiles`; at ≤ 720px: 21px and 25px, line-height 1.15) | Fraunces 400, −0.01em, `opsz` 48, `tabular-nums lining-nums` | Ruled figure rows and stat tiles |
| `.page-head h1` | 28 / 1.15 | Fraunces 500, −0.015em, `opsz` 96 | Page title |
| `.said`, `.hero-delta` | 17 / 1.4 | Fraunces italic 400, `opsz` 36, `lining-nums`, `--text-2` | Hero and section deltas (with coloured `.pos`/`.neg` span) |
| `body` | 15 / 1.45 | Source Sans 3 400, `lining-nums` | Default body text and text inputs |
| `row` (`.acct-name`, `.acct-bal`, `.tbl`, `.list-row`) | 14 (account name/balance) or 13 (tables, list rows) | 400 (500 for names and amounts) | Ledger rows and tables |
| `.help`, `.err` | 12.5 / 1.4 | 400 (`--text-2` / `--negative`) | Form help text and inline errors |
| `.btn`, `.card-link`, `.btn-link`, `.nav a` | 12 / 1 (`.card-link` 16px, `.btn-link` 1.4) | 600, uppercase, 0.08em–0.1em tracking | Buttons, action links, primary nav |
| `.lab`, `.tbl th`, `.field label`, `.ranges a`, `.legend` | 11.5 / 1.3 (`.ranges a` / 1, `.legend` / 16px; `.card-label`, `.acct-head`, `.badge`, `.mast-st`: 11) | 600, uppercase, 0.1em tracking, `--text-2` (`.mast-st`: `--text`) | Section margin labels, table headers, form labels, range tabs, legends, status |
| `.chart-y`, `.chart-x`, `.col-x` | 10.5 / 16 | `.chart-y` 400 tabular; `.chart-x`/`.col-x` 600 uppercase (0.1em / 0.08em) | Chart axes |

Rules: structural labels and controls (`.lab`, `.btn`, `.nav`, `.badge`, `.tbl th`, `.ranges`, `.legend`, x-axis ticks) use tracked uppercase small-caps; prose, page titles, inline links in text, empty states and row values stay sentence case. Form inputs switch to 16px on touch devices (`@media (pointer: coarse)`) so iOS does not zoom.

**Figures:** `.num` and `.m` apply `font-variant-numeric: tabular-nums lining-nums` (`white-space: nowrap` on `.num`). Display figures (`.hero`, `.figure`, `.figs dd`, `.tile-value`) also use `tabular-nums lining-nums` so numbers align cleanly across columns and updates.

### Chart palette

Eight hues in a **fixed order**, plus a neutral for "Other". The order is the colourblind-safety mechanism: neighbours in a stack or legend are the pairs that were checked. Regalia's order (violet, orange, aqua, yellow, magenta, green, blue, red) was validated by the Design Lead with the dataviz palette validator in both themes, checking adjacent pairs.

- Never generate a ninth hue. Extra series fold into **Other** (`--chart-other`).
- In light mode orange, aqua, yellow and magenta are below 3:1 against white. That is acceptable only because every chart also ships a legend, 2px gaps between segments, and a table view or accessible summary. Never colour *text* with a chart colour.
- Chart green/red (slots 6, 8) mean identity, not good/bad. Semantic `--positive`/`--negative` are different values and are used on text, icons, and `--chart-in` (income bars in `ColumnChart`).

**Colour follows the entity, not the rank.** Fixed assignments in `lib/categories.ts`, so "Food & drink" is the same violet on every page and after every filter:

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

`lib/categories.ts` holds this map (`CATEGORIES`, plus owner-defined custom categories from K1). Income and transfers have `slot: null` and render as a 10px hollow square (`1.5px` inset `--text-3`). Uncategorized (`null` or `"UNCATEGORIZED"`) renders in Fraunces italic `--gold-text` as `"Needs a category"`.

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

**Dimmed cents and zero-delta helpers (`src/ui/ui.tsx`):**
- `lib/format.ts` keeps `money()` as a plain string formatter and adds `moneyParts()` returning `{ sign, whole, cents, code }` (`cents` is empty for zero-decimal currencies such as JPY or KRW; `code` holds the ISO currency code for non-base currencies). `<Money>` (transaction amounts with sign/transfer tone) and `<Amount>` (general monetary figures) both render `cents` inside `<i class="ct">` (upright, weight 400, `--text-2`, `tabular-nums lining-nums`).
- `heroSizeClass(formatted)` steps `.hero-fig` down by integer digit count (`""` up to 6 digits, `"is-7"` at 7 digits, `"is-8"` at 8+ digits).
- `formatSpendingDelta()` renders values rounding to `$0` as `"No change"` (`tone: "neutral"`, `--text-2`) rather than a signed zero. `formatGainLoss()` renders investment gains rounding to zero at display precision (`< $0.50` whole, `< $0.005` cents) as neutral unsigned `$0` / `$0.00` in `--text-2`.

### Percentages

- Change: signed, 1 decimal — `+1.2%`, `−0.4%`. Below 0.05% in magnitude: `0.0%` in `--text-2`.
- Share of a whole: unsigned — whole numbers inside a bar (`46%`), 1 decimal in a table (`46.2%`). Non-zero below 0.1%: `<0.1%`.
- Division by zero or no prior period: `—`, never `∞%` or `NaN%`.

### Dates and times

- Transaction dates are **calendar dates, not instants.** Parse `YYYY-MM-DD` as a plain date and format it without a time zone shift (`timeZone: 'UTC'` on a UTC-midnight `Date`). Otherwise transactions move a day for anyone west of UTC.
- In rows: `Nov 18` in the current year, `Nov 18, 2025` otherwise.
- Day group headers (Transactions desktop ledger and phone list, when sorted by date): `Today`, `Yesterday`, then `Mon, Nov 16`.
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
| Width | Masthead and `main` share `.wrap`: `min(100%, 1008px)`, centred, 24px side padding (20px at 720px and below). Pages that opt into `wide: true` on `AppShell` (currently `/transactions`) use `.wrap.w-wide`: `min(100%, 1080px)` |
| Wordmark | A 24px `--gold` square holding a serif "B" in `--on-gold`, then "OpenBursar" in Fraunces 500 22px. Links to Overview |
| Status line | Right of the wordmark, 11px, 600, uppercase with 0.1em tracking. A 6px square, then the text. Square colour by state: `--positive` synced, `--accent` syncing, `--warning-mark` needs attention, `--text-3` stale. When Plaid is on Sandbox, a gold-square "Sandbox" comes first |
| Status text | "Not connected" (no square), "Syncing", "Synced 9:41 AM" (today), "Synced yesterday 9:41 AM", "Last sync 28 Nov" (older than a day), "Never synced". Times are the oldest connection's, in the household timezone, with the full date and zone in a tooltip. Problems read "1 connection needs sign-in", "2 connections failing to sync" or "3 connections need attention", and link to Settings |
| Double rule | 6px: 2px `--rs` on top, 1px `--rs` below (`.dbl`) |
| Nav row | Overview, Transactions, Spending, Investments, a 1px × 16px `--hair-2` separator, then Import and Settings. Links 46px high, 12px 600 uppercase, 0.1em tracking, 30px apart (22px at 880px and below), `--text-2`. Hover and current: `--text` with a 2px `--accent` underline that grows from the left in 120ms (no animation with reduced motion). Current link has `aria-current="page"`. 1px `--hair` rule under the row. Scrolls sideways rather than wrapping |
| Review count | An optional gold serif superscript after a nav label (for example, transactions to review). Screen readers hear "7 to review". Not wired to data yet |
| Tab bar (≤ 720px) | Replaces the nav row. 5 equal columns: Overview, Transactions, Spending, Investments, Settings (Import lives under Settings). Sticky at the bottom, `--bg`, 1px `--rs` top rule, `env(safe-area-inset-bottom)` padding. Each tab 56px: 20px icon over a 10.5px 600 uppercase label. Current tab: `--text` and a 2px `--accent` rule on its top edge |
| Page header | `PageHead`: optional `.lab.page-eyebrow` (`margin-bottom: 10px`) above `h1` in Fraunces 500 28px, optional subtitle 13px, page actions on the right |
| Icons | Inline SVG in `src/ui/icons.tsx`, 16px box (20px in the tab bar), `currentColor`; no icon library |

Login, OAuth consent and first-run error pages use no shell: a centred card on `--bg`.

### Page grid and sections

Statement D1 ([PR #23](https://github.com/openbursar/openbursar/pull/23)) replaced the 12-column boxed card grid with single-column stacked Statement sections (`.grid` is `minmax(0, 1fr)` with zero gap, and legacy `.span-*` classes span the full column).

- `main`: the shell's `.wrap` (`min(100%, 1008px)`, or `.wrap.w-wide` at `min(100%, 1080px)` on `/transactions`; 24px side padding, 20px at ≤ 720px), with 24px above and 48px below the content (16px and 32px at ≤ 720px).
- **Sections (`.sec`):** rendered by `<Card>` (`src/ui/ui.tsx`). Above a 1px `--hair` top rule (or `--rs` on hero sections with `.is-strong`), padding `26px 0 38px`. Desktop (≥ 880px) uses a two-column grid (`160px minmax(0, 1fr)`): the left margin column (`.sec-m`, `padding-right: 24px`) holds the uppercase `.lab` `<h2>` label, and the right body column (`.sec-b`) holds an optional right-aligned action row (`.sec-h`) above the content.
- **Two-column splits (`.duo`):** `1fr 1fr`, 40px gap, with a `1px solid var(--hair-2)` vertical rule and 40px left padding on the second column.
- **Hero header row (`.hero-row`):** flex row (`align-items: flex-end`, `justify-content: space-between`, 16px gap, 24px bottom margin) pairing the hero figure and delta with range links (`.ranges`) above a chart.
- **Figure rows (`.figs`, `.tiles`):** horizontal columns under a `1px solid var(--hair)` top rule (`padding-top: 20px`, `margin-top: 20px`), separated by `1px solid var(--hair-2)` vertical rules (`padding: 2px 24px`, first column `padding-left: 0`). Default 3 columns; `.figs.n2` is 2 columns (Assets / Liabilities on Overview, Unrealized gain / Cost basis on Investments); `.figs.n4` and `.tiles` are 4 columns.
- **Legacy `.card`:** Settings sections still use `<section class="card">`, now styled with no background or box border — just a `1px solid var(--hair)` top rule and `28px 0` padding.

| Breakpoint | Behaviour |
|---|---|
| ≥ 880px | `.sec` shows its 160px margin label beside `.sec-b`; `.duo` sits side by side. |
| ≤ 879px | `.sec` stacks into one column (`gap: 10px`, `padding: 22px 0`) with `.sec-h` left-aligned; `.duo` stacks with a `--hair-2` top rule on the second block. |
| ≤ 720px | Nav row becomes the sticky bottom tab bar (shell). `.only-desktop` hides and `.only-phone` shows, switching Transactions from `table.ledger` to `.dayp` + `ul.txl` and Investments Holdings to `.iv-hl`. Charts drop to 150px height (`padding-right: 60px`). `.figs`, `.figs.n4`, `.tiles` and `.split` fold into 2 columns (`row-gap: 18px`), removing left borders on odd columns. `.filt` stacks `.in` full-width (`44px`), `.totals` wraps (`figure` `21px`), and `.btn`, `.btn-icon`, `.input`, `select.input`, `.f-ctl`, `.f-on`, `.f-clear` and `.pager a` step up to 44px height (`.btn-sm` to 40px). |
| ≤ 599px | Every second x-axis label in `.chart-x.thin` is hidden; banners wrap cleanly. |

Nothing scrolls horizontally at 375px except explicitly scrollable wide tables (`.table-wrap`).

---

## 5. Pages

### 5.1 Overview

**Purpose:** answer "where do I stand, and is the data current?" in five seconds. Mirrors the MCP `overview` tool so the human and the agent see the same facts. Updated to match `src/web/pages/overview.tsx` (Statement D2, [PR #39](https://github.com/openbursar/openbursar/pull/39)).

When no active connection exists, Overview renders `<PageHead title="Welcome to OpenBursar" />` and `<SetupChecklist>`. Otherwise it renders stacked full-width Statement `<section class="sec">` rows in this order:

| Margin label (`.sec-m`) | Body (`.sec-b`) | Notes |
|---|---|---|
| **Net worth** (`.sec.is-strong`, + italic `.said` 30-day change summary) | `.hero-row` pairing `.figure.hero-fig` (sized via `heroSizeClass`) with `.ranges` (`1M`, `3M`, `6M`, `1Y`, `ALL`, hidden when `< 14` history days) → `LineChart` (`height={180}`) → `.figs` (`Assets`, `Liabilities` as unsigned magnitude, and `Change this year`, or `.figs.n2` without `change_365d`) + optional other-currency footnote | Default range is `1Y` when `histDays > 365`, else `ALL`. `< 2` snapshots renders `.chart-empty`. |
| **Notice** (only when a connection has `needs_reauth` or `error`) | `<Banner>` with `Reconnect` (Plaid Link) or `Review` (`/settings`) | One banner for a single broken connection or a combined count for multiple. |
| **Summary** | `.figs` / `.figs.n2` / `.figs.n4`: `Cash`, `Investments`, `Credit cards owed` (unsigned magnitude, `upIsGood: false`), and `Income this month`, each with optional `.sub` 30-day change (omitted when `$0`) | No sparklines. Account-type tiles render only when 30-day series data exists. |
| **Position** | **Accounts** + `Manage` link → grouped by `Cash`, `Credit cards`, `Loans`, `Investments`, `Other`. Each group has `.gh` (label + `<Amount>` subtotal) and `ul.led.is-acct` rows linking to `/transactions?account=<id>` (no monogram tiles; broken rows show `.stale` `"Reconnect needed"`) → `.grand` `Net worth` total | Whole row is a link (`hover: var(--sel)`). |
| **\<Current month\>** | `.duo` two-column split: left **Cash flow** (net `.figure`, `.said` summary, 6-month `ColumnChart` `height={130}` `mode="cashflow"`); right **Spending this month** (month-to-date `.figure`, `.said` pace summary, `.legend`, `LineChart` `height={130}` `fromZero` `xDays` `xTicks={4}` with optional dashed `Typical` compare line, `View spending` link) | Stacks vertically under `880px` with a `--hair-2` rule between the two blocks. |
| **Ahead** (only when upcoming bills exist) | **Upcoming bills** + 14-day total → up to 5 rows in `ul.led` with merchant, predicted date + cadence, and unsigned `<Amount>` + `est.` | Uses `Math.abs` for display amounts. |
| **Recent** | **Recent transactions** + `View all` link → 6 rows in `ul.led` with merchant (and optional `Pending` badge), date + `CategoryChip`, and `<Money>` | Below this, `<DashboardQueries>` renders any pinned saved queries. |

### 5.2 Transactions

**Purpose:** find and verify individual transactions. Everything is URL state (`?q=&range=&from=&to=&account=&category=&dir=&sort=&page=`), so the page is server-rendered, links are shareable, and Back works. Updated to match `src/web/pages/transactions.tsx` (Statement E, [PR #44](https://github.com/openbursar/openbursar/pull/44)).

The route uses `AppShell` with `wide: true` (`.wrap.w-wide`, `1080px` max width). When no connection exists, it renders `<PageHead title="Transactions" />` and `<EmptyState title="No transactions yet">` with `Connect account` (`/setup`). Otherwise it renders:

- **Page header (`PageHead`):** `.page-eyebrow` showing the filtered count (`N transactions` from `transactionTotals`), `h1` `"Transactions"`, and action links `Import CSV` (`.btn.btn-secondary` → `/settings/import`) and `Rules` (`.btn.btn-quiet` → `/settings#rules`). (Review counts and review workflows arrive in Statement F.)
- **Filter bar (`<form method="get" class="filterbar filt">`):** single-row desktop bar pairing a bottom-ruled search input (`.in.input-search`, placeholder `"Search merchant, note or amount"`, debounced 300ms by `src/client/filter-form.ts`) with four borderless uppercase `.f-ctl` `<select>` controls separated by `1px × 18px` `--hair-2` `.f-sep` rules:
  - **Date range** (`range`: `30d`, `90d`, `month`, `lastmonth`, `year`, `12m`, `all`, or `custom` when `from`/`to` are present; defaults to `all` unless `from`/`to` are set),
  - **Account** (`account`, populated from `listAccounts({ includeHidden: true })`),
  - **Category** (`category`, populated dynamically from `listCategories()`, including custom categories),
  - **Direction** (`dir`: `Money in and out`, `Money out`, `Money in`).
  - Hidden inputs preserve `from`/`to` (when `range=custom`) and non-default `sort`; `<noscript>` provides an `Apply` button.
  - When any filter is active, `.f-pills` renders removable `.f-on` links (label underlined in `2px solid var(--accent)` + `IconX`, clearing that single parameter and resetting `page`) followed by `Clear filters` (`.btn-quiet.f-clear` → `/transactions`).
- **Empty filtered state:** `<EmptyState title="No transactions match these filters">` with `Clear filters`.
- **Ledger (`<div class="lab tbl-l">Ledger</div>`):**
  - **Desktop (`> 720px`, `.only-desktop`):** 4-column fixed-layout `table.ledger`. Columns: `Date` (`.c-date`, `104px`, sortable `date_desc`/`date_asc` with `aria-sort`), `Description` (flexible; `title` carries the raw description; `.tx-merchant` bold merchant + optional `Pending` `.badge-outline`, with `<small>` account name + `.mask` last 4 on a second line), `Category` (`.c-cat`, `250px`, `<CategoryChip>` with dynamic `categoryLookup(categories)`), and `Amount` (`.c-amt.r`, `130px`, right-aligned `<Money>`, sortable `amount_desc`/`amount_asc` with `aria-sort`). When sorted by date (`date_desc` or `date_asc`), rows group under `tr.dayh` day headers (`dayHeader(d, today)`: `Today`, `Yesterday`, `Fri, May 1`) with no desktop day subtotals; sorting by amount renders a flat table. Pending rows (`.tx.is-pending`) mute `.tx-merchant` to `--text-2` and carry the inline `Pending` `.badge-outline`.
  - **Phone (`≤ 720px`, `.only-phone`):** when sorted by date, `.dayp` day headers over two-line `ul.txl` rows (`merchant` + optional `Pending` over `CategoryChip · Account mask`, right-aligned `<Money>`). When sorted by amount, flat `ul.txl` with `· <plainDate>` inserted between category and account.
- **Footer totals (`.totals`) and pagination (`nav.pager`):** `2px solid var(--rs)` top rule; left `.showing.lab` (`Showing 1 to 50 of N` via `showingRange()`), right bordered `Net` label + Fraunces `26px` (`21px` at `≤ 720px`) `<Amount sign="auto">` from `transactionTotals(filters)`. Below that, when `page > 1 || list.truncated`, `nav.pager` renders 50-per-page `‹ Previous` / `Next ›` `.btn-link` links (no infinite scroll).
- No chart on this page. A ledger is the right form for lookup; charts belong to Spending.
- Planned (Statement F / v0.2): row detail drawer and review workflows.

### 5.3 Spending

**Purpose:** where the money goes, how that is changing, and what recurs. Updated to match `src/web/pages/spending.tsx` (Statement D2, [PR #39](https://github.com/openbursar/openbursar/pull/39)).

`PageHead` carries the subtitle `"Excludes transfers between your accounts and card payments."` and `.ranges` period links (`30D`, `90D`, `1Y` via `?days=30|90|365`, default `30`). If there are no transactions, `<EmptyState>` is shown. Otherwise it renders stacked Statement `<section class="sec">` rows:

| Margin label (`.sec-m`) | Body (`.sec-b`) | Notes |
|---|---|---|
| **Spent, last N days** (`.sec.is-strong`, + italic `.said` delta vs. previous period) | `.figure.hero-fig` (via `heroSizeClass`) → 3-col `.figs`: `vs. previous N days` (`formatSpendingDelta`, `"No change"` on `$0`, with `%` `.sub`), `Daily average` (`across N days`), and `Recurring per month` (with bill count `.sub`) | Period deltas colour decreases green and increases red (`toneOf(delta, false)`). |
| **Where it went** | **By category** (`.sp-cats`): 5-column grid (`Category`, `2px` square `.sp-bar` in category slot colour scaled to the largest category, `Share`, `Amount`, `vs. prev.` via `formatSpendingDelta` with `.is-over` bold ink when spending rose) → `.sp-total` (`border-top: 2px solid var(--rs)`). Each category row links to `/transactions?category=…&start_date=…&end_date=…` | At `≤ 720px`, `.sp-head` hides and each row folds into a two-row grid (`name + amount` over `bar + share + delta`). |
| **Trend** (when ≥ 2 months have spending) | **Month by month** + 12-month average → 12-month `ColumnChart` (`height={190}`, `mode="spending"`, `dimBefore={11}` so the 11 prior months dim behind the current month) | Single-series ink bars, no legend, accessible `.sr-only` table outside `role="img"`. |
| **Merchants** | **Top merchants** (up to 10, `ul.led.sp-merch`): merchant name, `2px` square `.sp-bar` in `--chart-1`, and `<Amount>` | At `≤ 720px`, `.sp-bar` wraps onto its own full-width line under the row. |
| **Standing bills** (when recurring streams exist) | **Recurring** + monthly total → `ul.led` rows with merchant, cadence + `next <date>`, average `<Amount>`, and monthly equivalent `<small>` | Uses `Math.abs` for display amounts. |

### 5.4 Investments

**Purpose:** what is held, how it is split, how it has moved. Updated to match `src/web/pages/investments.tsx` (Statement D2, [PR #39](https://github.com/openbursar/openbursar/pull/39)).

`PageHead` renders `"Investments"`. If there are no holdings, `<EmptyState>` is shown. Otherwise it renders stacked Statement `<section class="sec">` rows:

| Margin label (`.sec-m`) | Body (`.sec-b`) | Notes |
|---|---|---|
| **Portfolio value** (`.sec.is-strong`, + italic `.said` past-year change) | `.figure.hero-fig` (via `heroSizeClass`) → `LineChart` (`height={200}`, `tone="ink"`, or `.chart-empty` when `< 2` points) → `.figs.n2.iv-figs` (`Cost basis` and `Unrealized gain` from `summarizePortfolioTotals()`, formatted with `formatGainLoss()`) | Positions with `cost_basis == null` or `unrealized_gain == null` are excluded consistently from totals. |
| **Mix** | **Allocation** + asset-class count → `10px`-tall square `.iv-bar` (`2px` gaps, `min-width: 3px`, `role="img"`, no in-bar text) → `.iv-tbl.iv-al` (`Asset class` with `10×10` `.iv-sq` swatch, `Share`, `Value`, plus `Total` footer) | Table replaces the earlier `.legend` row so shares and values stay aligned and readable in both themes. |
| **Positions** | **Holdings** grouped by account. Desktop (`> 720px`, `.only-desktop`): `.iv-tbl.iv-hold` (`Holding` ticker + security name, `Quantity`, `Price`, `Value`, `Gain or loss` via `formatGainLoss()`, `Share`), `.iv-gh` account subtotals, `.iv-tot` portfolio footer. Phone (`≤ 720px`, `.only-phone`): `.gh` account headers + two-line `ul.iv-hl` rows (ticker + share / value; security name + share count / gain-loss) + `.grand` total. | `.iv-foot` notes `"Excludes N position(s) without cost basis from gain totals."` when any position lacks cost basis. |
| **Activity** (when investment activity exists) | **Recent activity** → up to 8 rows in `ul.led` (`investmentActivity({ limit: 8 })`) with description (or `type + ticker`), date + account, and `<Amount>` | |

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

All sizes in px. Updated to match `src/client/globals.css`, `src/client/csv-import.css` and `src/ui/ui.tsx` through Statement C ([PR #16](https://github.com/openbursar/openbursar/pull/16)), Settings Privacy & data ([PR #21](https://github.com/openbursar/openbursar/pull/21)), Statement D1 ([PR #23](https://github.com/openbursar/openbursar/pull/23)), Statement D2 ([PR #39](https://github.com/openbursar/openbursar/pull/39)) and Statement E ([PR #44](https://github.com/openbursar/openbursar/pull/44)). Every interactive component has rest / hover / focus-visible / active / disabled states; focus uses the global ring from section 8.

### Stat tile and figure rows (`.tiles`, `.figs`, `StatTile`, `Delta`)
- No card box, no background fill, and no sparkline (`StatTile` accepts `series` for compatibility but does not render a sparkline).
- Placed inside `.tiles` (4 columns, 2 columns at ≤ 720px) or `.figs` (3 columns default; `.figs.n2` for 2 columns; `.figs.n4` for 4 columns), separated by `1px solid var(--hair-2)` vertical rules under a `1px solid var(--hair)` top rule.
- Label (`.tile-label`, `.figs dt`): `11.5 / 1.3`, 600, uppercase, 0.1em tracking, `--text-2`, `min-height: 30px` (`0` at ≤ 720px).
- Value (`.tile-value`, `.figs dd`): Fraunces 400 `30 / 1.15` (`28` in `.figs.n4` and `.tiles`; at ≤ 720px: `21` / `25`), `tabular-nums lining-nums`, `opsz` 48.
- Tile delta (`.tile-delta`): `13 / 1.35`, `margin-top: 4px`, arrow icon + coloured `.pos`/`.neg` span + muted period.
- Standalone hero/section `Delta` (`.said.hero-delta`): Fraunces italic 400 `17 / 1.4`, `opsz` 36, `--text-2` with coloured `.pos`/`.neg` span and arrow (`IconUp` / `IconDown`).

### Ledger and account list rows (`.led`, `.gh`, `.grand`, legacy `.acct-row`)
- **Statement D2 ledger (`ul.led`):** two-column grid (`minmax(0, 1fr) auto`), `min-height: 56px` (`52px` on `.led.is-acct`), `padding: 9px 0`, `border-top: 1px solid var(--hair)` (`1px solid var(--rs)` on the first row unless immediately following `.gh`). Title `.t` is `15 / 1.3` 600; sub-line `.s` is `13 / 1.35` `--text-2`; right-aligned `.amt` is `15` 500 tabular (`.is-stale` drops to `--text-2`, `<small>` sub-label `11` 600 uppercase).
- **Overview accounts (`ul.led.is-acct`):** no monogram tiles; each `<li><a>` spans the full row (`hover: var(--sel)`) linking to `/transactions?account=<id>`. Broken connections render an inline `.stale` (`10.5px` 600 uppercase with `2px solid var(--warning-mark)` underline) `"Reconnect needed"` mark.
- **Group header (`.gh`) and grand total (`.grand`):** `.gh` carries uppercase `.lab` left, Fraunces `19px` (`17px` at ≤ 720px) `.tot` right, and a `1px solid var(--rs)` bottom rule. `.grand` carries a `2px solid var(--rs)` top rule and a Fraunces `26px` `.figure` total.
- Legacy `.acct-row` / `.mono-tile` rules remain in `globals.css` for other pages (e.g. Settings).

### Transactions ledger and shared tables (`table.ledger`, `ul.txl`, `.totals`, legacy `.tbl`)
- **Statement E Transactions ledger (`table.ledger`, desktop `> 720px`):** `table-layout: fixed`, tabular lining figures, `margin-top: 12px`. Column headers (`th`): `36px` tall, bottom-aligned (`padding: 0 0 8px`), `11.5px` 600 uppercase `0.1em` tracking `--text-2`, `border-bottom: 1px solid var(--rs)`; fixed widths `104px` (`.c-date`), flexible Description, `250px` (`.c-cat`), `130px` right-aligned (`.c-amt.r`).
- **Ledger rows:** `td` is `44px` tall (`padding: 6px 0`, `border-bottom: 1px solid var(--hair)`), hover `--sel` on non-header rows. Date cell (`td.d`): `13.5px` `--text-2`. Description cell (`td.de`): `padding-right: 16px`, bold (`600`) merchant + optional `Pending` `.badge-outline` over `12.5px` `--text-2` `<small>` account + mask. Amount cell (`td.am`): `15px` `500` tabular `<Money>` with dimmed `<i class="ct">` cents. Pending rows (`.tx.is-pending`) mute `.tx-merchant` to `--text-2`.
- **Day group headers:** desktop `tr.dayh td` (`52px`, `padding: 22px 0 6px`, `border-bottom: 1px solid var(--hair-2)`, `.lab` in `--text`) and phone `.dayp` (`padding: 22px 0 6px`, `border-bottom: 1px solid var(--hair-2)`) render when sorted by date.
- **Phone ledger (`ul.txl`, `≤ 720px`):** two-column grid (`minmax(0, 1fr) auto`, `column-gap: 16px`, `min-height: 58px`, `padding: 9px 0`, `border-bottom: 1px solid var(--hair)`); title `.t` (`600`), sub-line `.s` (`13px` `--text-2` flex-wrap with `CategoryChip`, optional date when sorted by amount, and account), right-aligned `.amt` (`15px` `500` tabular).
- **Footer totals (`.totals`) and pagination (`nav.pager`):** `.totals` has a `2px solid var(--rs)` top rule (`margin-top: 18px`, `padding-top: 16px`), left `.showing` (`13px` `--text-2`), right bordered `.totals > div` (`padding-left: 28px`, `border-left: 1px solid var(--hair-2)`) with Fraunces `26px` `.figure` (at `≤ 720px`, `.showing` takes `flex-basis: 100%` so `.totals > div` wraps onto the next line with no left border and a `21px` `.figure`). `nav.pager` sits below (`padding: 16px 0 0`, `12px` `--text-2`; links get `min-height: 44px` at `≤ 720px`).
- **Legacy `.tbl`:** `th` `36px` (`border-bottom: 1px solid var(--rs)`), `td` `40px` `13px` (`padding: 0 12px`, `16px` outer edges, `border-bottom: 1px solid var(--hair)`), hover `--sel`, retained in `globals.css` for other tables.

### Category chip (`CategoryChip`, `.chip`, `.dot`)
- Inline: `10×10` square mark (`border-radius: 0`) + label, gap `9px`, `13 / 1.3`, label in `--text`. No pill background.
- Accepts an optional `lookup?: CategoryLookup` (built via `categoryLookup(listCategories())`) so owner-defined K1 custom categories resolve their label and colour slot dynamically.
- Spending categories fill `--c` (`--chart-1` … `--chart-8`, or `--chart-other` for Other).
- Income and transfers (`slot: null`) use a hollow square: transparent background with `box-shadow: inset 0 0 0 1.5px var(--text-3)` (`.dot-none`).
- Uncategorized (`null` or `"UNCATEGORIZED"`) renders no square mark: `"Needs a category"` in Fraunces italic `--gold-text` (`.chip-uncat`).

### Ruled section and chart block (`Card` → `.sec`)
- `<Card>` renders a ruled Statement `.sec` (`border-top: 1px solid var(--hair)`, or `--rs` with `.is-strong`), with `.sec-m` margin label (`h2.lab`) and `.sec-b` body (optional `.sec-h` action row).
- Hero sections pair `.hero` + `Delta` with `.ranges` inside `.hero-row` (`margin-bottom: 24px`) above `LineChart`, and `.figs.n2` below.
- Range links (`.ranges`): `gap: 16px`, `min-height: 32px`, `11.5px` 600 uppercase 0.1em tracking `--text-2`; active link (`aria-current="true"` or `"page"`) gets `--text` and a `2px solid var(--accent)` bottom rule.
- Empty chart state (`.chart-empty`): `120px` tall, `--surface-2`, square (`border-radius: 0`), centred `13px` `--text-2` message.

### Allocation: segmented bar and breakdown table (`.iv-bar`, `.iv-tbl.iv-al` on Investments)
- `10px`-tall square flex bar (`.iv-bar`), `2px` gaps, `min-width: 3px` per segment, `flex` = value. No text is printed inside segments so light-mode fills never fail text contrast.
- Breakdown table beneath (`.iv-tbl.iv-al`): columns `Asset class` (with `10×10` square `.iv-sq` swatch), `Share` (rounded whole percent), and `Value` (`<Amount>`), plus a `Total` footer row (`border-top: 2px solid var(--rs)`).
- Bar container carries `role="img"` and an `aria-label` listing every class and percentage.

### Date-range picker and filter bar (`.filterbar.filt`)
- Transactions uses `<form method="get" class="filterbar filt">` enhanced by `src/client/filter-form.ts` (300ms debounced search, auto-submit on select change; sibling content dims to `0.6` opacity while `[data-pending]`).
- Search input (`.filt .in`): `230px` (`min-width: 170px`, full-width `44px` at `≤ 720px`), `40px` tall, bottom-ruled (`1px solid var(--border-strong)`, focus `--accent` + `0 1px 0 0 var(--accent)`).
- Select controls (`.f-ctl`): borderless uppercase `11.5 / 1.3` 600 `0.1em` tracking, `min-height: 40px` (`44px` at `≤ 720px`), `max-width: 165px` on desktop (`none` at `≤ 720px`), CSS chevron in `--text-2`, separated by `1px × 18px` `--hair-2` `.f-sep` rules (`.only-desktop`). Hover and active (`.is-active`) switch text colour to `--accent` (no pill fill).
- Active filter pills (`.f-pills`, `flex-basis: 100%`): removable `.f-on` links (`11.5px` 600 uppercase `0.1em`, `min-height: 40px` / `44px` at `≤ 720px`, `2px solid var(--accent)` underline on label + `14px` `IconX`) plus `.f-clear` (`Clear filters`).

### Sync-status indicator

Replaced by the masthead status line in section 4 (Statement B): a 6px square plus text, with clock times in the household timezone. It takes the place of the sidebar-footer design that stood here.

### Connection-error banner (`Banner`, `.banner`)
- Statement notice style (`.note` look): no fill, no box border, no radius. Full content width above the content, `border-left: 2px solid` (`--warning-mark` default/`.banner-warn`, `--negative` `.banner-error`, `--info` `.banner-info`), padding `6px 0 6px 18px`, gap `18px`, `13px`, `role="status"`.
- Leading warning icon (`--warning`, `--negative` or `--info`), bold title + `--text-2` detail sentence, optional `.btn-secondary.btn-sm` action button. Wraps cleanly under `600px`.

### Buttons (`.btn*`, `.card-link`, `.btn-link`)

| Variant | Rest | Hover / active | Use |
|---|---|---|---|
| Primary (`.btn-primary`) | `--accent-solid` fill + border, `--on-accent` text | `--accent-solid-hover` fill + border | One per view at most: Connect account, Allow, Save |
| Secondary (`.btn-secondary`) | Transparent, `1px solid var(--text)`, `--text` | `--text` fill, `--bg` text | Default action |
| Quiet / Ghost (`.btn-ghost`, `.btn-quiet`) | Transparent, `--text`, `1px` underline (`offset: 4px`, or bottom hairline rule on `.btn-quiet`), padding `0 2px` (`.btn-icon`: no underline, padding `0`) | Hover `--accent`, active `--accent-hover` | Secondary/inline actions (`Rules`, `Clear filters`), `⋯` icon trigger |
| Danger (`.btn-danger`) | Transparent, `1px solid var(--negative)`, `--negative` text | `--negative` fill, `--bg` text | Remove, Revoke |
| Danger solid (`.btn-danger-solid`) | `--negative` fill + border, `--on-negative` text (`#ffffff` light / `#1c0f2b` dark) | — | Destructive confirm button inside dialogs |
| Link (`.card-link`, `.btn-link`) | `12px` 600 uppercase 0.08em tracking `--accent`, `1px` `--hair-2` baseline | `1px` `currentColor` underline grows from left in 120ms, `--accent-hover` | Section footers ("View all", "Manage") |

- Base `.btn`: `40px` tall (`44px` at ≤ 720px), padding `0 22px`, `12 / 1` 600 uppercase, 0.08em tracking, `border-radius: 0`, gap `8px`, `14px` icons. Small `.btn-sm`: `32px` (`40px` at ≤ 720px), padding `0 14px`. Large `.btn-lg`: `44px`. Icon-only `.btn-icon`: `40px` wide (`44px` at ≤ 720px; `32px` for `.btn-sm.btn-icon`).
- Pressed: `transform: translateY(1px)`. Disabled (`:disabled`, `[aria-disabled="true"]`): `opacity: 0.38`, `cursor: not-allowed`.
- **Links inside running prose** (`:is(p, li, .help) :is(.card-link, .btn-link)`): revert to sentence case, inherited font size, 600 weight, plain `1px` underline (`offset: 3px`) and no trailing chevron icon.

### Inputs and controls (`.input`, checkbox, segmented, switch)
- Single-line `.input` and `select.input`: `40px` tall (`44px` at ≤ 720px; `44px` `.input-lg`), `padding: 0`, transparent background, bottom rule only (`1px solid var(--border-strong)`), square, `15 / 1.45` (`16px` under `pointer: coarse`), placeholder `--text-3`.
- Multi-line `textarea.input`: full `1px solid var(--border-strong)` box, `min-height: 80px`, `padding: 8px 10px`.
- Hover: `--text-2` rule/border. Focus: `--accent` rule/border plus `0 1px 0 0 var(--accent)` shadow (`0 0 0 1px` on `textarea`); in `forced-colors: active`, `2px solid CanvasText` outline. Invalid (`aria-invalid="true"`): `--negative` rule/border + shadow. Disabled: `opacity: 0.38`, `cursor: not-allowed`.
- Labels (`.field label`, `.label`): `11.5 / 1.3` 600 uppercase 0.1em tracking `--text-2`. Checkbox labels revert to `15 / 1.45` 400 sentence case `--text` with `min-height: 40px`.
- Select chevron (`select.input`) and search magnifier (`.input-search`): drawn with CSS gradients using `--text-2` so they adapt to both light and dark themes.
- Checkbox (`input[type="checkbox"]`): `16×16` square, `1.5px solid var(--text)`, checked fills `--text` with a `--bg` checkmark.
- Segmented control (`.segmented`): `1px solid var(--text)` outer border and dividers, `32px` tall `12px` 600 uppercase buttons (`min-width: 40px`, padding `0 14px`); hover `--sel`; selected (`aria-pressed="true"`) fills `--text` with `--bg` text.
- Read-only code field (`.codefield`): `min-height: 40px`, bottom rule `1px solid var(--border-strong)`, mono `13px` + attached `.btn-secondary.btn-sm` Copy button.
- Toggle switch (`.switch`, Settings → Privacy & data): `38×20` square track (`1.5px solid var(--text)`) with `10×10` square thumb; `aria-checked="true"` fills `--text` with `--bg` thumb; paired with visible `On`/`Off` text (`.switch-state`). Adapts with `CanvasText`/`Highlight` in `forced-colors: active`.

### Toast (`.toast`)
- Bottom-right `24px` from edges (`left: 16px; right: 16px; bottom: 72px; width: auto` at ≤ 1023px); `320px` wide, `min-height: 52px`, padding `12px 20px`, gap `14px`, `14px`.
- Inverted ink ground (`background: var(--text)`, `color: var(--bg)`), `1px solid var(--text)` (`--border-strong` in dark), `--shadow-overlay`, square (`border-radius: 0`). Icon uses `--toast-icon`; links and buttons inside use `--bg` with an underline.

### Also needed (small)
- **Status badges (`.badge*`):** Statement `.st` style — no pill, no fill; `11 / 1.2` 600 uppercase 0.1em tracking with a `7×7` square before the text (`--text-3` default/outline/neutral, `--positive` `.badge-pos`, `--negative` `.badge-neg`, `--gold` square + `--gold-text` `.badge-review`). `.badge-warn` omits the square and draws a `2px solid var(--warning-mark)` underline under `--text`.
- **Dialog (`dialog.dialog`):** native `<dialog>`, `min(400px, calc(100vw - 32px))`, square, `1px solid var(--text)` (`--border-strong` in dark), `--surface`, `--shadow-overlay`, padding `24px`, backdrop `rgba(0,0,0,.4)`. Heading `h2`: Fraunces 500 `18 / 1.2`; body `13px` `--text-2`; right-aligned actions.
- **Menu / popover (`details.menu`, `.menu-pop`):** square, `--surface`, `1px solid var(--text)` (`--border-strong` in dark), `--shadow-overlay`, padding `4px`, `min-width: 180px`; items `40px` tall, `14px`, hover `--sel`. Closed on outside click by `src/client/behaviors.ts`.
- **Step marks (`.step-mark`, `.csv-step-n`):** `20×20` squares (`border-radius: 0`), `11.5 / 1` 600 tabular: done = `--positive` fill with `--bg` check (CSV stepper includes screen-reader `"(done)"`); current = `--text` fill with `--bg` numeral; waiting/todo = `1.5px` inset `--text-3` border with `--text-2` numeral; forced-colors mode draws `1.5px solid CanvasText` borders.
- **Empty state (`.empty`):** centred (`max-width: 620px`), `48×1px` `--rs` rules above and below, Fraunces italic 400 `19 / 1.4` (`opsz` 36) title and `--text-2` body, optional action link/button.
- **Icons (`.icon`):** inline SVG in `src/ui/icons.tsx`, `stroke-width: 1.25` (`1.5` on `12px` `.icon-sm`).
- **Spinner (`.spinner`):** stays round (`12×12`, `border-radius: 50%`), `1.5px` `--border-strong` with `--text-2` top arc.

---

## 7. Charts

### Hand-rolled, server-rendered SVG and HTML. No chart library.

Updated to match `lib/charts.ts`, `src/ui/line-chart.tsx`, `src/ui/column-chart.tsx`, `src/client/chart-hover.ts` and `src/client/globals.css` through Statement D2 ([PR #39](https://github.com/openbursar/openbursar/pull/39)).

- `lib/charts.ts` — `niceTicks`, `sampleIndexes`, `toPct` (pure helpers, zero dependencies).
- `src/ui/line-chart.tsx` (`LineChart`) — server-rendered single-series or comparison line chart. Supports `height` (default `180`, drops to `150` at ≤ 720px; Overview Spending pace passes `130`, Investments passes `200`), `fromZero`, `xDays`, `xTicks`, and `tone="series" | "ink"` (`tone="ink"` draws the Investments portfolio line in `--text`). When the last point lies in the first fifth of the chart (`x <= 20%`), `.direct` gets `.is-above` (`transform: translate(0, calc(-100% - 12px))`) so early-month labels clear the point and comparison line.
- `src/ui/column-chart.tsx` (`ColumnChart`) — server-rendered column chart supporting dual-series `mode="cashflow"` (paired Income/Spending bars with legend, wired to Overview's 6-month Cash flow at `height={130}`) and single-series `mode="spending"` (Spending bars only, no legend, optional `dimBefore` index dimming earlier bars via `.col-bar.is-dim` to `opacity: 0.3` in light / `0.42` in dark, wired to Spending's 12-month Trend at `height={190}`).
- `src/client/chart-hover.ts` (`initChart`, attached by `src/client/behaviors.ts`) — reads `data-chart` and `data-keys` on `figure.chart`, snaps a crosshair and hover square to the nearest x on `pointermove` or keyboard input, and updates the tooltip using `textContent` only.

**The technique that makes server rendering responsive:**

1. Draw lines and gridlines in an SVG with `viewBox="0 0 100 100"` and `preserveAspectRatio="none"`, stretched to the plot box with CSS. Coordinates are percentages, so the server never needs the pixel width.
2. Put `vector-effect: non-scaling-stroke` on every SVG element so stroke widths stay constant however the box stretches.
3. Render **all text as HTML** positioned with `left`/`top` percentages over the plot (tick labels, direct end label, tooltip). HTML text uses the real fonts and stays crisp and selectable.
4. Render end and hover markers as absolutely positioned square HTML elements so they never distort.
5. Draw **grouped columns as HTML**: a CSS grid of `.col-group` columns inside `.col-plot`, each holding paired `10px` square `.col-bar` divs sized with `height: N%`.

### Mark rules

| Mark | Spec |
|---|---|
| Primary line (`.line`) | `1.25px`, miter joins, butt caps, `--chart-1` (`--text` with `tone="ink"` / `.chart-ink`). **Straight segments between points — no smoothing**, no area fill. |
| Comparison / reference line (`.line-muted`) | `1px`, `--text-3`, dashed (`stroke-dasharray: 4 3`). |
| End marker (`.end-dot`) & direct label (`.direct`) | `5×5` square in the series colour (`--chart-1` or `--text`), plus the final value in Fraunces 500 `14px` offset `8px` to the right (`.chart` reserves `72px` right padding, `60px` at ≤ 720px); when `x <= 20%`, `.direct.is-above` lifts the label above the point |
| Columns (`.col-bar`) | `10px` wide, square (`border-radius: 0`), `3px` gap between paired bars in `mode="cashflow"`: Income in `--chart-in` (`var(--positive)`), Spending in `--text`. In `mode="spending"`, single Spending bar per period; bars before `dimBefore` get `.is-dim` (`opacity: 0.3` light / `0.42` dark) |
| Ranked horizontal rule-bar (Spending `.sp-bar`) | `2px` tall square rule (`border-radius: 0`) on a `--hair` track, filled in category slot colour (`.sp-cats`) or `--chart-1` (Top merchants) |

### Axes, gridlines and legends

- **Y-axis (`.chart-y`):** 3–5 "nice" ticks from `niceTicks()`. `10.5px` `--text-2`, tabular, vertically centred on their gridline; `.narrow` shrinks the gutter when the axis uses compact K/M labels (`≥ 10,000`). No axis line or tick marks.
- **Gridlines (`.gridlines line`):** horizontal only, `1px` dotted (`stroke-dasharray: 1 3`) in `--hair-2`.
- **Baseline:** when `fromZero` is set, the zero line (`.zero`) is solid `1px` `--rs`. `ColumnChart` always starts at zero with a `1px solid var(--rs)` bottom border on `.col-plot` and dotted gridlines above zero.
- **X-axis (`.chart-x`, `.col-x`):** `10.5px` 600 uppercase (`0.1em` tracking on line charts, `0.08em` on column charts), `--text-2`. Line charts edge-align the first and last labels and hide every even label under `600px` (`.chart-x.thin`).
- **Legend (`.legend`):** `11.5 / 16` 600 uppercase `0.1em` tracking `--text-2`, gap `4px 18px`. Line keys are `14×2px` solid (`.key-1`) and `14px` `1px dashed var(--text-3)` (`.key-muted`); column keys (`.col-key`) are `8×8` squares.

### Tooltip and hover (`LineChart`)

- **Crosshair and marker:** `1px` vertical `.crosshair` in `--text-3` snaps to the nearest data x anywhere in `.chart-plot`; a `7×7` square `.hover-dot` marks the series value.
- **Tooltip box (`.tooltip`):** square (`border-radius: 0`), `--surface`, `1px solid var(--text)` (`--border-strong` in dark), `--shadow-overlay`, padding `8px 10px`, `12 / 16`, `min-width: 128px`. First line is the date in `--text-2`; then one row per series with its `.key` line key, label in `--text-2`, and right-aligned `600` tabular value.
- **Position:** `12px` to the right of the crosshair, flipping to the left past `55%` of the plot width; pinned at `top: 4px`. `pointer-events: none`.
- **Keyboard:** `figure.chart` is focusable (`tabIndex={0}`); `←`/`→` step one point, `Shift+←`/`→` step seven, `Home`/`End` jump, `Esc` dismisses.
- **Touch:** `touch-action: pan-y` on `.chart-plot` so horizontal drags scrub and vertical drags scroll the page.
- **Safety:** all tooltip strings are inserted with `textContent`, never `innerHTML`.
- **ColumnChart accessibility:** the plot container carries `role="img"` and a summary `aria-label`, and a full `<table class="sr-only">` renders **outside** `role="img"` so screen readers can read every period. Individual bars also carry `title` attributes.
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

**Semantics:** one `<h1>` per page; section labels are `<h2>`; `<nav aria-label="Primary">`; current page marked with `aria-current="page"`; `LineChart` renders `<figure role="img">` with a takeaway `aria-label`, and `ColumnChart` places its `role="img"` on the plot wrapper with a `<table class="sr-only">` outside `role="img"`; dates in `<time datetime>`; live regions only for toasts, the sync indicator and the error banner.

**Reduced motion:** transitions are short (120ms colour/underline, 60ms button press). Under `prefers-reduced-motion: reduce`, `* { transition: none !important; animation: none !important; }` disables all transitions and animations. There is no parallax, count-up, chart draw-in or auto-playing motion.

**Touch and zoom:** primary buttons and single-line inputs step up to 44px tall at ≤ 720px (`.btn-sm` to 40px) and inputs are 16px on coarse pointers; the layout holds at 200% zoom and at 320px width (text wraps, tables scroll); do not set `maximum-scale` or `user-scalable=no`.

**Forced colours (Windows high contrast):** borders are real borders so controls survive; `@media (forced-colors: active)` gives focused inputs a `2px solid CanvasText` outline, step marks a `1.5px solid CanvasText` border, and the `.switch` toggle `CanvasText`/`Highlight` colours (`forced-color-adjust: none`).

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
