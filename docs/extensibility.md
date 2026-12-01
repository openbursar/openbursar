# Extensibility and deploy-anywhere (design)

Status: proposal, revision 2 (after `docs/extensibility-review.md`; responses in section 12). Nothing here is built
unless marked **exists**. Written against branch `cloudflare` at 5976695. Claims nobody ran are marked **verify**.

## 1. Summary of decisions

1. **Four extension points.** Packs (data: queries, rules, views, inputs, alerts), Events (HTTP out), Ingest (HTTP in),
   Code plugins (in-process). Everything else proposed is mapped onto these or cut (section 9).
2. **Packs carry most of the weight.** A pack can add MCP tools, a dashboard page with charts, a form for
   owner-entered numbers (budgets, goals) and alerts, all as data in the SQL sandbox, with no code and no rebuild.
3. **Events are small.** No outbox: a per-endpoint watermark over `first_seen_at`. No patches in responses. Text
   presets for ntfy, Discord and Slack, so "ping my phone when a bank breaks" needs no middleman.
4. **One write path for machines:** an MCP tool `annotate_transactions` under an opt-in OAuth scope. Claude, a script
   or a webhook receiver all categorize through it. Events never write.
5. **Remote providers push** a `SyncBatch` to `POST /api/ingest/v1`. Nothing is pulled from a URL.
6. **Code plugins are vendored folders** in `plugins/`, discovered at build time. No user-edited config file, no npm
   dependencies, no zod: a plugin is a plain object and needs zero imports.
7. **Stable contracts:** `agent_*` views, event envelope, ingest body, pack format, plugin API. One integer version
   each, additive-only, enforced by snapshot tests.
8. **Docker first.** `@cloudflare/workers-oauth-provider` loads on Node with a one-line bundler alias (verified by the
   reviewer). Passkeys dictate the network story: localhost, Tailscale, a tunnel, or a reverse proxy. Never a LAN IP.
9. **Adding a data egress or write channel needs a fresh passkey assertion**, not only a session cookie.

## 2. Goals and non-goals

Goals
- Add a bank source, an MCP tool, a dashboard view, a budget, an alert or a categorizer **without forking and without
  a pull request upstream**; most of it without a rebuild, on the Workers free plan.
- Same code on Cloudflare Workers + D1, Node in Docker with a SQLite file, later Vercel + Turso.
- Updates from upstream `release` never conflict with a user's extensions.
- Each contract fits on one page and is tested in CI.

Non-goals
- **Sandboxing code plugins.** A code plugin is trusted code with the database and the secrets.
- **A registry or in-app installer for code**; code stored in the database; code fetched at runtime.
- **Plugin client JS, custom React pages, rule actions in code, pre-commit hooks.**
- **Multi-user.** One owner per deployment.
- **Money movement.** No extension point may initiate a payment or transfer. Permanent.
- **A password or "trust the LAN" login.** It would be a second authentication system guarding bank data.

## 3. The four extension points

| | Packs | Events | Ingest | Code plugins |
|---|---|---|---|---|
| For | anyone | anyone with a phone or an automation tool | anyone who can write a script | TypeScript/JS authors |
| Adds | MCP tools, dashboard views, input forms, rules, alerts | notifications, automations | a data source | MCP tool in code, provider with a connect flow, in-process event handler |
| Install | paste or upload in Settings | URL in Settings | create connection, copy token | copy a folder, redeploy (Docker: mount, restart) |
| Rebuild | no | no | no | yes on Workers, no on Docker |
| Runs | SQL sandbox | receiver's machine | sender's machine | the OpenBursar process |
| Trust | read-only, sandboxed; as trusted as a pasted prompt | receives the events you tick | writes one connection, reads nothing | full |

Plus one core capability these lean on: the **annotate scope** (section 7).

## 4. Packs (no code)

**Exists:** saved queries (`lib/saved-queries.ts`: parameterized read-only SQL over `agent_*`, MCP tool `q_<slug>`,
overview card) and rules (`lib/rules.ts`). **New:** a pack is one JSON file carrying several, plus display hints,
inputs and alert flags.

```json
{
  "openbursar_pack": 1,
  "id": "budget",
  "version": "1.0.0",
  "title": "Monthly budget",
  "description": "Budget per category against this month's spending.",
  "requires": { "agent_schema": 1 },
  "inputs": [
    { "key": "FOOD_AND_DRINK", "label": "Food & drink budget", "type": "number", "default": 600 },
    { "key": "ENTERTAINMENT", "label": "Entertainment budget", "type": "number", "default": 100 }
  ],
  "queries": [
    {
      "slug": "vs_actual",
      "title": "Budget vs actual",
      "description": "This month's spending per budgeted category.",
      "sql": "select d.key as category, d.number as budget, round(-coalesce(sum(t.amount), 0), 2) as spent from agent_data d left join agent_transactions t on t.category = d.key and t.is_transfer = 0 and t.amount < 0 and t.date >= $1 where d.namespace = 'budget' group by d.key, d.number",
      "params": [{ "name": "since", "type": "date", "required": false, "default": "month_start" }],
      "display": { "kind": "bar", "x": "category", "y": ["spent", "budget"] },
      "expose_as_tool": true
    },
    {
      "slug": "over",
      "title": "Over budget",
      "description": "Categories over budget this month.",
      "sql": "select d.key as category, round(-sum(t.amount) - d.number, 2) as over_by from agent_data d join agent_transactions t on t.category = d.key and t.is_transfer = 0 and t.amount < 0 and t.date >= $1 where d.namespace = 'budget' group by d.key, d.number having -sum(t.amount) > d.number",
      "params": [{ "name": "since", "type": "date", "required": false, "default": "month_start" }],
      "alert": true
    }
  ],
  "rules": [
    { "name": "Netflix", "match": { "merchant_contains": "netflix" }, "action": { "category": "ENTERTAINMENT" }, "priority": 100 }
  ]
}
```

### 4.1 Contract

- **Queries** are `QueryInput` plus optional `display` and `alert`. **Rules** are the input of `parseRule`.
- `display`: `{ kind: "table" | "stat" | "line" | "bar", x?, y?: string[] }`. Rendered server-side with what
  **exists** (`ResultTable`, `lib/charts.ts`, `src/ui/line-chart.tsx`); `bar` is a small addition to `lib/charts.ts`.
  No client JS. Default `table`.
- **A pack gets a page:** `/views/<pack id>` lays out the pack's input form, then its queries in file order, and
  appears in the sidebar under the pack title. This is the "custom view" extension point.
- **Inputs** are owner-entered values that SQL can read. One core table `fin_data(namespace, key, value, updated_at)`
  and view `agent_data(namespace, key, value, number, updated_at)` (`number` is `value` cast when numeric, else null).
  A pack's inputs live under namespace = pack id. Types `number | text | date`. Limits: 100 inputs per pack, 4 KiB
  per value. `agent_data` is agent-visible by design and documented as **not for secrets**.
- **Alert:** a query with `"alert": true` runs after syncs; when it returns rows and they differ from the last ones
  announced, core emits the event `query.matched` (section 5). At most 5 alert queries are active per deployment.
- **Category values are an open key** in the format (`^[A-Z][A-Z0-9_]{1,39}$`). Today import accepts only keys in
  `CATEGORIES`. If core later allows owner-defined categories, accepting more values is additive, so the pack format
  does not need a new version either way.
- Rules with `match.account_id` are rejected (ids are per deployment).
- **Limits enforced by `parsePack`:** file 256 KiB, 30 queries, 200 rules, title 120 chars, description 500,
  stored slug `<pack id>_<slug>` at most 48 chars (the column's check constraint).
- **Import** validates everything first (`validateQueryInput` runs each query in the sandbox; `parseRule`), and is
  all-or-nothing. Paste or file upload only.
- **Upgrade and removal:** rows carry `pack` and `pack_modified`. Editing a pack row in Settings sets
  `pack_modified = 1` and keeps the tag. Re-import replaces unmodified rows, skips modified ones and reports them.
  "Remove pack" deletes unmodified rows, untags modified ones, and deletes the pack's `fin_data` namespace after a
  confirmation.
- **Export:** "Export as pack" writes the owner's own queries and rules in the same format.

### 4.2 Security

- A pack cannot write, read `fin_*`, or reach the network. Rules write only `category_rule` / `is_transfer_rule`.
- **A pack is as trusted as a prompt you paste into Claude.** Its titles, descriptions, parameter descriptions and
  **result rows** all reach an agent, and the harm of an injection is in the agent's other connectors, not here.
  Mitigations: imported queries arrive with `expose_as_tool = 0` and `show_on_dashboard = 0` ("enable all" in the
  preview); enabling tools needs a fresh passkey assertion (section 8); the preview shows every title,
  description, SQL statement and the first 5 result rows; text lengths are capped; pack tool descriptions get the
  suffix `(from pack <id>, third-party)`.
- Nothing auto-updates.

### 4.3 Budget on Workers free (5M rows read/day)

- Nothing caps rows *read* by a query today; the sandbox caps joins and rows returned. So: the import preview shows
  `meta.rows_read` from each validation run; a query above **20,000 rows read** cannot be placed on the overview,
  on a pack page above the fold, or flagged `alert` (on Node `rows_read` is absent and the gate is skipped).
- `listRules` scans `fin_transactions` once per rule on every Settings load (**exists**, a 200-rule pack would cost
  about 1M reads per page view). Fix with the pack work: match counts are computed on demand (button) with one
  statement over all rules.
- Pack pages run their queries on view, not on a schedule. Alert queries run once per sync, in the drain invocation.

## 5. Events (outbound HTTP)

**Who:** "tell me when a connection breaks", "tell me when I am over budget", "append new transactions to a
spreadsheet", "wake my categorizer".

| type | when | `data` | delivery |
|---|---|---|---|
| `transactions.new` | rows first seen, with `date` within 30 days of first being seen | `{ transactions: [agent_transactions row, ...] }`, at most 100 per delivery | ordered, retried (watermark) |
| `sync.completed` | after a sync or ingest of a connection | `{ connection_id, provider, institution, reason, ok, counts: { accounts, transactions_upserted, transactions_removed, holdings }, errors: [string] }` | one attempt |
| `connection.status` | a connection's status changes | `{ connection_id, provider, institution, status, previous, error }` | one attempt |
| `query.matched` | an alert query's non-empty result changed | `{ slug, title, rows: [...] }` (at most 50 rows) | one attempt, re-tried at the next sync |
| `ping` | "Send test" | `{}` | one attempt |

- The 30-day window replaces any "skip the first sync" logic: history backfills (Plaid's historical update, CSV,
  a large first ingest) are never announced, whatever triggered them, and a new connection still announces its
  recent month. The window also bounds the backlog; there is no per-sync cap.
- `sync.completed` has its own explicit payload above. The internal `SyncSummary` type is not the contract.
- Pending rows are included (`pending: 1`). A posted row that replaces a pending one under a new id is a second
  event, and annotations on the old id are lost (existing behaviour); receivers dedupe on `id`.

Envelope (`format: "json"`, the default):

```json
{ "id": "evt_01JE8Z0R3K8M9Q2V5T7W", "type": "transactions.new", "version": 1,
  "created_at": "2026-12-03T11:17:42.118Z", "instance": "https://bursar.example.com",
  "data": { "transactions": [ { "id": "5b0e...", "date": "2026-12-02", "amount": -42.17, "currency": "USD",
    "merchant": "Blue Bottle", "description": "SQ *BLUE BOTTLE", "category": "FOOD_AND_DRINK", "account": "Checking", "pending": 0 } ] } }
```

Rows are `select * from agent_transactions`: one data shape, one compatibility policy.

**Signing: Standard Webhooks** (standardwebhooks.com), so receivers use an existing verifier.

```
webhook-id: evt_01JE8Z0R3K8M9Q2V5T7W
webhook-timestamp: 1796296662
webhook-signature: v1,<base64( HMAC-SHA256( secret, "<id>.<timestamp>.<raw body>" ) )>
```

The secret (`whsec_...`, 32 random bytes) is generated here and shown once. Receivers reject timestamps older than
5 minutes and dedupe on `webhook-id` (delivery is at-least-once).

**Text presets (alerts without code).** `format: "text"` sends a one-line summary built by core instead of the
envelope: "Chase: needs re-authentication", "3 new transactions, largest -$412.10 at Delta", "Over budget: 2 rows
(FOOD_AND_DRINK 48.20, ...)". Body preset per endpoint: `raw` (ntfy), `{"content": ...}` (Discord),
`{"text": ...}` (Slack). No template language. Text deliveries are unsigned (the receivers do not verify).

**Endpoint record** (`fin_endpoints`): `id, name, url_enc, host, events (json), format, preset, secret_enc,
sent_through, enabled, failures, last_status, last_error, last_delivery_at, created_at`. The URL is stored encrypted
(a Discord or Slack webhook URL is itself a secret) and only `host` is displayed. At most 10 endpoints.

**What a remote endpoint gets:** the events ticked for it and nothing else: no credentials, no `raw`, no way to read
more. An endpoint subscribed only to `connection.status` receives no financial data. The form says per event what
leaves ("descriptions, amounts, merchants and account names of new transactions go to `<host>`").

**Delivery: a watermark, not a queue**
- New column `fin_transactions.first_seen_at` (set on insert, untouched on conflict) with index
  `(first_seen_at, id)`. Each endpoint stores `sent_through = (first_seen_at, id)`, initialised to "now" on creation.
- Drain, per endpoint subscribed to `transactions.new`: select up to 100 rows after the watermark inside the date
  window, send, advance the watermark on 2xx, stop on failure. Ordered; nothing is stored twice; "replay the last N
  days" is setting the watermark back.
- Other events are built and sent once in the drain that follows their cause; a failure is recorded in `last_error`.
- **Delivery never runs inside a sync.** After its batch commits, a sync records what happened (status transition
  and summary go in the `fin_sync_runs` row it already writes) and fires one self-request `POST /api/cron/drain`
  (same derived bearer and transport as the existing `/api/cron/connection` fan-out; on Node a direct call). The
  drain has its own invocation: its own 50 subrequests, CPU and `waitUntil` time. It sends at most 10 deliveries.
- Retry policy, entire: the next drain. Drains happen after every sync and on an **hourly tick** (a second Cron
  Trigger upstream; the Node scheduler does the same). 20 consecutive failures or one 410 disable the endpoint and
  Settings shows why.
- Timeout 10 s, redirects not followed. On Workers the URL must be `https:`; on Docker `http:` to private hosts is
  allowed (sidecars).

**Emission points** (needs two refactors first, milestone D0)
- Status is written in five places today (`syncOnce` catch, the atomic batch, the webhook route, connect-complete,
  `disconnectConnection`) and none reads the previous value. One `setConnectionStatus(id, status, error)` returning
  the previous status replaces them; the batch path gets the previous status from the lease update (`returning`).
- `applyBatch` takes no `reason` and ingest bypasses `syncOnce`. A shared `afterApply(conn, result, reason)` step
  (rules, then record-and-trigger-drain) is called by sync, ingest and CSV import.

**Budget on Workers free**
- No endpoints: one read of `fin_endpoints` per sync (0 rows), no self-request. Hourly tick idle: one read.
- With endpoints: the sync adds that one read and one self-request. The drain reads endpoints (at most 10), one
  index range per endpoint (rows sent, at most 100 each), and up to 5 alert queries (each under the 20k gate).
- Writes: one watermark update per successful delivery.
- CPU: stringify 100 rows plus one HMAC is under a millisecond; waiting on receivers is not CPU.

## 6. Ingest (inbound HTTP)

**Who:** someone with a scraper, an exchange API script, a payroll export, a brokerage no aggregator supports.
`SyncBatch` (`lib/providers/types.ts`) is plain data and the provider contract already says "fetch and normalize,
never touch the database". Ingest is that type over HTTP, applied by the same `applyBatch`.

```
POST /api/ingest/v1
authorization: Bearer obi_<43 chars>
content-type: application/json

{ "accounts": [ { "externalId": "brokerage-1", "name": "Old 401k", "type": "investment", "currency": "USD", "current": 81234.55 } ],
  "transactions": { "upsert": [ { "externalId": "2026-12-01-0001", "accountExternalId": "brokerage-1",
      "date": "2026-12-01", "amount": -12.00, "description": "Record-keeping fee" } ] },
  "securities": [ { "externalId": "VTSAX", "ticker": "VTSAX", "name": "Vanguard Total Stock Mkt Idx Adm" } ],
  "holdings": [ { "accountExternalId": "brokerage-1", "securityExternalId": "VTSAX", "quantity": 612.4, "value": 81234.55 } ],
  "cursor": { "last": "2026-12-01" } }

200 { "ok": true, "accounts": 1, "transactions": { "upserted": 1, "removed": 0 }, "holdings": 1, "warnings": [] }
```

`GET /api/ingest/v1` with the same token returns `{ "cursor": ..., "last_synced_at": ... }` so a stateless script
can resume. Semantics are the provider contract's: negative = money out, major units, idempotent on `externalId`.

Rules the contract states and the route enforces
- **Paging.** `transactions`, `investmentTransactions`, `balanceHistory`, `holdingHistory` are upserts and may be
  split across requests (later pages may send `accounts: []`). **`holdings` and `recurring` are full replacements**
  (`buildStatements` deletes before inserting) and must be complete in one request; too many is a 413, not a page.
- **Limits on Workers:** 256 KiB body (rejected on `content-length` before reading), 500 transactions, 200
  accounts, 2,000 history rows, 2,000 holdings. On Docker: 16 MiB and 20,000 transactions.
- **Validation** (zod schema mirroring `SyncBatch`, new): ISO dates, finite amounts, `category` not in `CATEGORIES`
  becomes null, `logoUrl` / `website` dropped unless `https:`, `raw`, `status` and `warnings` from the body ignored,
  unknown keys dropped.
- **Security ids are namespaced** `<connection id>:<externalId>` before `applyBatch`: `fin_securities` is keyed
  `(provider, external_id)` and every push connection has provider `push`.
- **Push connections are never pulled.** New `capabilities.pull: boolean` on `Provider` (default true; `push` and
  `csv` false). `syncAll` and `runScheduledSync` skip `pull: false`, so cron and "Sync now" do not touch the cursor,
  `last_synced_at` or status of a push connection and spend no invocation on it.

Security model
- The token is 32 random bytes; only its SHA-256 is stored, in a uniquely indexed column. A lookup is one row read
  and a failure writes nothing. There is **no rate limiter**: a 256-bit token cannot be guessed, and a limiter that
  writes on failure would let anyone burn the write quota or lock the script out.
- The token may write that one connection and read its cursor. It reads nothing else.
- The route is public and self-authenticating like `/api/webhooks/*` (add to `isPublicPath`).
- Creating or rotating a token needs a fresh passkey assertion (section 8).
- Worst case with a leaked token: junk rows in one connection; deleting the connection removes them.

Why not pulled remote providers: the author would have to host a public HTTPS server that returns bank data to
whoever passes its signature check, and most scrapers run on a laptop or NAS that a Worker cannot reach. If pull is
ever wanted, the body is the same `SyncBatch`.

## 7. Annotate scope (the one machine write path)

DESIGN.md already commits to "annotations only" for agents under a separate, off-by-default OAuth scope. This
document builds that once and routes every categorizer through it, instead of a second write path in Events.

- OAuth scope `mcp:annotate`, a checkbox on the consent page, **off by default**; the grant list shows it.
  The static `MCP_TOKEN` never has it.
- Tool `annotate_transactions({ items: [{ id, category?, note? }], overwrite?: false })`, at most 100 items.
  `category` must be a key of `CATEGORIES` (or null to clear); `note` at most 500 chars; unknown ids are reported,
  not fatal. Writes `category_user` and `note`, the columns that already exist and that sync never touches.
- By default it only fills rows where `category_user` and `category_rule` are both null, so a bulk categorizer
  cannot override the owner's rules or earlier choices; `overwrite: true` is for "recategorize this one" in a chat.
- Who uses it: Claude in a conversation ("categorize what the rules missed" works on history too, which events never
  cover); a script or webhook receiver with its own OAuth grant, woken by `transactions.new`, answering whenever its
  LLM is done.
- Invariant with a test: no MCP tool, pack or plugin API can create an endpoint, an ingest token or a grant, or
  change a connection.

## 8. Code plugins

**Who:** authors who need what data cannot do: an MCP tool that computes or calls an API, a provider with a connect
flow and stored keys (Teller, GoCardless, Akahu), an event handler without a second service.

### 8.1 Contract

```ts
// lib/plugin/index.ts (types only; a plugin needs no imports at all)
export const PLUGIN_API = 1;

export interface Plugin {
  id: string;                     // ^[a-z][a-z0-9_]{1,23}$; prefixes everything the plugin registers
  version: string;
  apiVersion: 1;
  fields?: ConfigField[];         // keys and settings, rendered as a form on Settings > Plugins
  tools?: PluginTool[];
  providers?: Provider[];         // lib/providers/types.ts
  on?: { [T in EventType]?: (event: EventOf<T>, ctx: PluginCtx) => Promise<void> };
}

export type ConfigField = { key: string; label: string; secret?: boolean; required?: boolean; help?: string };

export interface PluginTool {
  name: string;                   // registered as x_<plugin id>_<name>
  title: string;
  description: string;
  params: QueryParam[];           // the saved-query parameter shape (lib/saved-queries.ts); core builds the schema
  run(args: Record<string, string | number | null>, ctx: PluginCtx): Promise<unknown>;   // JSON-serializable
}

export interface PluginCtx {
  /** Read-only SQL over agent_* through the same sandbox as query_sql. Parameters are $1..$n. */
  query(sql: string, params?: (string | number | null)[]): Promise<Record<string, unknown>[]>;
  /** Values of `fields`; secrets decrypted. Env OB_PLUGIN_<ID>_<KEY> overrides the stored value. */
  config: Record<string, string | undefined>;
  /** Rows in fin_data under namespace x_<id>: readable by SQL and agents through agent_data. Not for secrets. */
  data: { get(key: string): Promise<string | undefined>; set(key: string, value: string | number | null): Promise<void> };
  today: string;                  // household-local YYYY-MM-DD
  baseUrl: string;
  log(message: string, data?: unknown): void;
}
```

```js
// plugins/coffee/index.js : a complete plugin, no imports
export default {
  id: "coffee", version: "0.1.0", apiVersion: 1,
  tools: [{
    name: "habit", title: "Coffee habit", description: "Coffee spending per week for the last N weeks.",
    params: [{ name: "weeks", type: "number", required: false, default: 8 }],
    run: ({ weeks }, ctx) => ctx.query(
      "select strftime('%Y-%W', date) as week, round(-sum(amount), 2) as spent from agent_transactions " +
      "where merchant like '%coffee%' and date >= date($1, '-' || $2 || ' days') group by 1 order by 1",
      [ctx.today, Number(weeks) * 7]),
  }],
};
```

- **One config shape.** `ConfigField[]` is used by plugins and by providers (`Provider.fields`, new, next to the
  built-ins' zod `configSchema` until they are ported). Secret fields are stored with `setSecret` (encrypted).
- **One parameter vocabulary.** Tool inputs are `QueryParam[]`, as in packs; core builds the zod schema with the
  function that already does it for `q_*`. No foreign zod instances reach the MCP SDK.
- **Tools** are annotated `readOnlyHint: true, openWorldHint: true` (they may return third-party content).
- **Handlers** receive the same envelope as webhooks, run in the drain invocation after delivery selection, and
  return nothing. A plugin that wants to categorize does so as a client of the annotate scope, or asks for 8.4.
- **Providers need a data-driven connect UI first.** Today `settings.tsx` and `src/ui/setup.tsx` hardcode a label map
  and one island per provider. Before plugin providers are accepted, the built-ins move to rendering from data:
  `connect.kind: "token" | "redirect" | "upload" | "none"` plus `fields`, with SimpleFIN ported as the proof and a
  new `GET /api/connect/:provider/callback` for `redirect` (`begin` returns a URL, `complete` gets the query).
  `widget` (Plaid Link, SnapTrade) stays built-in only: it needs provider-specific browser code.

### 8.2 Discovery and install

- **Install = copy a folder into `plugins/`. Remove = delete it.** `scripts/gen-plugins.mjs` (run by build, dev,
  typecheck and test) writes the git-ignored `plugins/.registry.ts` importing every `plugins/*/index.{ts,js}`.
  Imports stay static, type-checked and bundled on every target. There is no config file to merge.
- **User-owned path:** `plugins/**` (upstream ships `plugins/README.md` only; an upstream CI check fails any change
  beyond it). Users never add files to `migrations/` and keep deploy settings in dashboard variables, not in
  `wrangler.jsonc`, which is upstream's file.
- **Dependency-free or self-bundled.** No `package.json` edits, no `plugins/package.json`. Use `fetch`, not SDKs.
- **Load checks:** id format, `apiVersion === PLUGIN_API`, unique id, no collision of provider ids or tool names
  with built-ins. A failing plugin is skipped and listed with its error; the app still starts.
- **Docker, stock image:** set `OB_PLUGIN_DIR` to a read-only mount; every `*.mjs` in it is `import()`ed at boot.
  **Unset by default**: a directory that is scanned by default would run whatever lands in the mount.
- **Settings > Plugins** lists loaded plugins (id, version, source, tools, providers, events, form, last errors).
- **Updating a copy:** upstream ships `.github/workflows/update.yml` (manual or weekly): merge `upstream/release`,
  open a pull request, never force. Docs warn that GitHub's "Sync fork > Discard commits" deletes local plugins.
  Whether a Deploy-button copy is a fork at all is unchecked (**verify**); the workflow works either way.

| | Packs, Events, Ingest, annotate | Code plugin |
|---|---|---|
| Cloudflare | Settings UI | add folder to `plugins/` in your copy, push; Workers Builds redeploys |
| Docker, stock image | Settings UI | `.mjs` in the mounted `OB_PLUGIN_DIR`, restart |
| Docker, own image / Vercel later | Settings UI | as Cloudflare, then build |

### 8.3 Security, failure isolation, budget

- A plugin runs with the database binding, the passphrase-derived keys and unrestricted `fetch`. `PluginCtx` is the
  supported surface, not a boundary. The README and Settings say: "install a plugin only if you would run its code
  with your bank login". Anything imported from outside the contract is unsupported.
- Core never passes decrypted provider secrets to tools or handlers; namespaces tool names, provider ids, config
  and data; wraps each call in try/catch with a 10 s wall-clock timeout; logs failures. It cannot preempt a hot loop.
- **Bundle:** core is about 460 KiB gzip of 3 MiB; the build prints each plugin's size (esbuild metafile).
- **CPU:** tools are registered per MCP request by looping over plain objects; no plugin code runs at registration.
- **Rows read / subrequests:** `ctx.query` has the caps of `query_sql`; plugin `fetch` shares its invocation's 50.

### 8.4 Plugin-owned tables: still deferred

`agent_data` now covers the cases that motivated them (budgets, goals, manual values, small FX tables). The prefixes
`x_<id>_*` and `agent_x_<id>_*` stay reserved. Revisit when a plugin needs more than key-value rows.

## 9. Sensitive actions and versioning

**Fresh passkey assertion.** Sessions last 7 days rolling. A stolen cookie must not be able to create a channel that
outlives it. These actions require a WebAuthn assertion within the last 5 minutes (a short signed marker cookie set
by `/auth/reauth`): create or edit an endpoint, create or rotate an ingest token, enable pack tools, approve a
grant with `mcp:annotate`. One Settings panel, "Data in and out", lists endpoints, ingest tokens, grants with the
annotate scope and enabled pack tools.

**Versioning.** Five contracts, one integer version each. Within a version changes are **additive only**; a breaking
change gets a new version and release notes. No per-endpoint version pinning until a v2 exists.

| Contract | Version lives in | Enforced by |
|---|---|---|
| `agent_*` views | view `agent_meta` (`schema_version`, `app_version`, `base_currency`, `timezone`) | `tests/db/contract.test.ts` against `docs/contracts/agent-v1.json` (`pragma table_info` snapshot; a removed or renamed column fails) |
| Events | `version` in the envelope | `docs/contracts/events-v1.json` (JSON Schema) used by tests |
| Ingest | URL `/api/ingest/v1` | the zod schema is the validator and the test fixture |
| Pack format | `openbursar_pack` | `parsePack` + sample packs imported in CI |
| Plugin API | `PLUGIN_API` / `apiVersion` | `examples/plugins/*` compiled and loaded in CI |

`SyncBatch` is also the internal provider type; a built-in provider needing a breaking change there forces `/v2`.

## 10. Deploy targets

| | Cloudflare (exists) | Docker / Node (next) | Vercel + Turso (later) |
|---|---|---|---|
| Entry | `src/worker.ts` | `src/node.ts` | new |
| SQL | D1 binding | `openNodeSqlite(file)` (**exists**) | libSQL adapter behind `SqlDb` |
| KV for OAuth | KV namespace | `SqlKv` over `fin_kv` (**exists**) | `SqlKv` |
| Migrations | `wrangler d1 migrations apply` | `migrate(db)` at boot (**exists**) | `migrate(db)` at build |
| Schedule | Cron Triggers: daily sync fan-out, hourly drain | in-process tick | platform cron calling `/api/cron/*` |
| Background | `ctx.waitUntil` | tracked promises, awaited on shutdown | platform `waitUntil` |
| Static assets | `assets` binding | served from `public/` | platform |

Vercel + Turso needs only the adapter (acceptance test: `tests/db/adapter.test.ts`), an entry and cron config.
Not scheduled.

### 10.1 Docker

**Node entry.** Open the database, `migrate`, build `env` (`DB`, `OAUTH_KV: new SqlKv(DB)`, secrets), `bindEnv`,
load plugins, serve `createWorker(...).fetch` over `node:http`, serve `public/`, start the scheduler.
- `@cloudflare/workers-oauth-provider` starts with `import { WorkerEntrypoint } from "cloudflare:workers"`, which
  Node cannot resolve. `scripts/build-server.mjs` aliases `cloudflare:workers` to `lib/runtime/cf-workers-stub.ts`
  (`export class WorkerEntrypoint {}`). Reviewer-verified with an in-memory KV: metadata 200, client registration
  201, `/api/mcp` 401 with the right challenge. Tests therefore run against the **built bundle**.
- The provider throws at construction unless the resource URL is HTTPS or loopback. So `BASE_URL` is validated at
  boot (https, or http on a loopback host) and the process exits with a readable message otherwise.
- `BASE_URL` is authoritative: the entry rewrites every request's origin to it, so the passkey rpID, the OAuth
  issuer and the same-origin check ignore the `Host` header. This also bounds the per-origin `OAuthProvider` cache
  in `src/app.ts`, which is otherwise keyed by an attacker-chosen host.
- **`query_sql` must not block the server.** `node:sqlite` is synchronous with no timeout, and the tool text
  promises 5 s. On Node, `readonlyQuery` runs in a `worker_thread` holding a second connection opened read-only,
  terminated after 5 s. That is also a real read-only barrier behind the tokenizer.
- Session cookies are `__Host-` + `Secure`. Only when `BASE_URL` is an `http://localhost` origin, the entry drops
  the prefix and `Secure` (Safari's handling of Secure cookies on plain localhost is unchecked, **verify**).

**Image**

```
FROM node:24-slim            multi-stage, amd64 + arm64, no native modules
/app/dist/server.mjs         esbuild bundle of src/node.ts
/app/public/  /app/migrations/
/data/                       VOLUME: openbursar.db (+ -wal, -shm)
USER node   EXPOSE 3000
HEALTHCHECK CMD node -e "fetch('http://127.0.0.1:3000/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "dist/server.mjs"]
```

At boot the entry checks that `/data` is writable and otherwise exits naming its own uid (the classic bind-mount
failure). Compose uses a named volume and publishes `127.0.0.1:3000:3000`, so nobody serves plain HTTP on the LAN by
accident. Published as `ghcr.io/<owner>/openbursar:<version>` and `:release`.

| var | required | meaning |
|---|---|---|
| `OWNER_PASSPHRASE` or `OWNER_PASSPHRASE_FILE` | yes | the single secret (setup code + key root) |
| `BASE_URL` | no (`http://localhost:3000`) | public origin; validated at boot; authoritative |
| `PORT`, `OB_DB_PATH` | no (3000, `/data/openbursar.db`) | |
| `OB_SYNC` | no (`on`) | `off` disables the scheduler |
| `OB_PLUGIN_DIR` | no (unset) | directory of `.mjs` plugins |
| `RESET_OWNER`, `MCP_TOKEN`, `PLAID_*` | no | as on Cloudflare |

**Scheduler.** One timer: at boot and every 5 minutes, sync when the last `cron` run in `fin_sync_runs` is older than
20 hours (so a laptop that slept still syncs when it wakes), and drain events when the last drain is older than an
hour or a sync just ran. Sync runs inline (no fan-out). Leases already make overlap harmless. One process per file.

**Backup.** `node dist/server.mjs backup <file>` (`VACUUM INTO`, safe while running). The key is not in the file: a
leaked backup reveals no bank tokens, and a restore needs the same `OWNER_PASSPHRASE`. `d1_migrations` has wrangler's
shape, so a D1 export should open under the image and the reverse (**verify**).

**Who Docker is for, by effort** (the opening of `docs/docker.md`)

1. **Try it:** `docker run -p 127.0.0.1:3000:3000 -e OWNER_PASSPHRASE=... -v ob:/data <image>`. Demo data,
   dashboard on that machine, Claude Code on that machine.
2. **Private:** Tailscale Serve. HTTPS on your tailnet, dashboard on your devices, Claude Code on tailnet devices.
3. **Public:** a named Cloudflare Tunnel (needs a domain on Cloudflare), Tailscale Funnel (needs HTTPS certificates
   and the `funnel` node attribute in the tailnet policy), or your own reverse proxy. Only this path works with
   claude.ai, and it is more work than the Deploy button. The doc says so.

| Mode | Dashboard login | claude.ai | Claude Code | Claude Desktop app |
|---|---|---|---|---|
| `http://localhost:3000` | yes, same machine | no | yes, same machine | not via its connector UI (believed to be brokered remotely, **verify**); `MCP_TOKEN` + a stdio bridge such as `mcp-remote` |
| LAN IP or `.local` over HTTP | **no** (no secure context; an IP is not a valid rpID) | no | no | no |
| Tailscale Serve | yes, tailnet devices | no | yes, tailnet devices | as localhost row |
| Tailscale Funnel | yes | yes (**verify**) | yes | yes |
| Named Cloudflare Tunnel / reverse proxy | yes | yes | yes | yes |

Passkeys bind to the hostname (rpID = hostname, **exists** in `rpFor`), and the OAuth issuer is the origin: choose
the hostname before the first passkey. Quick tunnels (`trycloudflare.com`) change hostname on every start and are
documented as unusable. Compose profiles: `cloudflared` (`TUNNEL_TOKEN`) and `tailscale` (`TS_AUTHKEY` + serve config).

## 11. What is cut

| Proposed (lead or revision 1) | Decision | Why |
|---|---|---|
| Category maps in packs | cut | A remap is a rule on `provider_category`. |
| Remote providers pulled by URL | Ingest (push) | Works behind NAT; only our surface is exposed. |
| Remote enrichers; patches in webhook responses; `category_ext` columns; one-annotator rule | annotate scope | One write path that also covers history and slow LLMs; no new columns. |
| Outbox, backoff ladder, dropped-row accounting | watermark | Payloads are rebuilt from the database anyway. |
| Per-endpoint version pinning, custom headers, batch size | cut | Additive-only is the whole policy until a v2 exists. |
| URL import for packs | cut | Paste and upload cover it; one fewer server-side fetch. |
| `openbursar.config.ts`, npm plugins, `plugins/package.json`, `OB_PLUGINS` install at start | build-time folder scan; `OB_PLUGIN_DIR` | No merge surface, no network at boot, no transitive dependencies next to bank credentials. |
| zod in the plugin API, `ctx.state` private JSON | `QueryParam[]`, `ctx.data` over `fin_data` | Zero-import plugins; data that SQL can join. |
| Rule actions, CSV formats, exporters, widgets/pages from code, pre-commit hook, plugin migrations | cut or deferred | Packs cover views; "Download CSV" in core covers export; the rest has no user yet. |
| Ingest rate limiter | cut | A 256-bit token needs none; a writing limiter is a denial-of-service lever. |
| Wall-clock `OB_SYNC_AT` | staleness check | A fixed time is missed whenever the machine sleeps. |

## 12. Build order

### 12.1 Rules for implementing agents

- One milestone = one branch off `main` = one pull request into `main` (until 2026-11-30 this was `cloudflare`). Start only when every dependency is merged.
- **Migration numbers are pre-assigned** below. Use exactly that file name; never renumber. Never edit an existing
  migration. A migration that touches a view must keep `tests/db/contract.test.ts` green.
- "Owns" = files the milestone creates or may rewrite. "Touches" = shared files where only the described edit is
  allowed. New Settings UI goes in a new file under `src/web/pages/` or `src/ui/` and is wired into `settings.tsx`
  with one import and one line, to keep parallel branches mergeable. Same for routes: new file, one `route()` line.
- Done = `npm run typecheck`, `npm test`, `npm run test:node`, `npm run build` and
  `npx wrangler deploy --dry-run` all pass, plus the listed conditions, each of which is an automated test named in
  the pull request description. Worker bundle growth is reported in the description.
- New tests go in `tests/unit/` or `tests/db/` (picked up by `scripts/test.mjs`); only A1a adds a test mode.
- If a done-condition cannot be met, stop and report; do not weaken the test.

Order: **A1a, B1** (parallel) → A1b, A1c, A2, S1 (parallel) → A3 → C1 → C2 → C3 → C4, C5 → E1 → E2 → F1a → F1b →
F1c → F2, U1 → D0 → D1 → D2 → D3 → D4 → F3 → G1. Milestones on one line separated by commas may run in parallel.

### 12.2 Phase A: Docker

**A1a Node entry.** Branch `ext/a1a-node-entry`. Deps: none. Migration: none.
- Owns: `src/node.ts`, `scripts/build-server.mjs`, `lib/runtime/cf-workers-stub.ts`, `lib/runtime/wait-until.ts`,
  `tests/server/flows.test.ts`. Touches: `package.json` (scripts `build:server`, `test:server`), `scripts/test.mjs`
  (mode `server`, included in `all`), `src/app.ts` (`GET /healthz`: 200 `{ok:true}` when a `select 1` works; public).
- Done when, against the built `dist/server.mjs` on a temp database and port, over real HTTP: (1) `/healthz` 200;
  (2) claim + passkey registration + login with `tests/helpers/virtual-authenticator.ts`; (3) OAuth metadata 200,
  dynamic registration 201, authorize + token exchange + refresh, all stored through `SqlKv`; (4) MCP `tools/list`
  and `overview` with the access token return 200; (5) unauthenticated `/api/mcp` is 401 with `WWW-Authenticate`.

**A1b Node hardening.** Branch `ext/a1b-node-hardening`. Deps: A1a. Migration: none.
- Owns: `lib/runtime/node-config.ts` (env parsing), `tests/server/config.test.ts`. Touches: `src/node.ts`,
  `lib/auth/core.ts` (cookie attributes from a per-request "insecure localhost" flag only).
- Done when: boot with `BASE_URL=http://192.168.1.5:3000` exits non-zero with a message containing "BASE_URL";
  a request with `Host: evil.example` still yields issuer = `BASE_URL` in OAuth metadata; `OWNER_PASSPHRASE_FILE`
  works; `/assets/app.js` is served with a content type; an unwritable data directory exits naming the uid; with
  `BASE_URL=http://localhost:<port>` the session cookie has no `Secure` and no `__Host-`, with https it has both.

**A1c Read-only worker.** Branch `ext/a1c-readonly-worker`. Deps: A1a. Migration: none.
- Owns: `lib/runtime/readonly-worker.ts`, `tests/server/readonly.test.ts`. Touches: `lib/runtime/types.ts`
  (optional `SqlDb.readonly?(sql, params, timeoutMs)`), `lib/runtime/node-sqlite.ts` (implement it),
  `lib/db.ts` (`readonlyQuery` uses it when present; D1 path unchanged).
- Done when: a deliberately slow query returns an error within 6 s while a concurrent `/healthz` answers 200 in
  under 1 s; a write statement sent straight to the worker connection fails read-only; `tests/db/sandbox.test.ts`
  passes under `OB_TEST_DB=node`.

**A2 Scheduler and backup.** Branch `ext/a2-scheduler`. Deps: A1a. Migration: none.
- Owns: `lib/runtime/scheduler.ts`, `tests/unit/scheduler.test.ts`. Touches: `src/node.ts` (start/stop, `backup`
  subcommand, SIGTERM drain).
- Done when, with an injected clock and the demo provider: a tick with no `cron` run in 20 h writes one
  `fin_sync_runs` row of kind `cron`; a second tick 5 min later writes none; a clock jump of 3 days produces exactly
  one run; `OB_SYNC=off` produces none; SIGTERM during a sync lets the batch commit; `backup` produces a file that
  opens and has the same row counts.

**A3 Image and compose.** Branch `ext/a3-docker`. Deps: A1b, A1c, A2. Migration: none.
- Owns: `Dockerfile`, `.dockerignore`, `docker-compose.yml`, `docs/docker.md`, `.github/workflows/docker.yml`.
- **CI is the verifier** (most agent sandboxes cannot run containers). The agent's local done-condition: the
  workflow file passes `actionlint` if available, and `npm run test:server` passes. CI done-conditions: image builds
  for amd64 and arm64; the amd64 container becomes healthy; the A1a checks pass against it; it runs as non-root
  with a read-only root filesystem and only `/data` writable; compose publishes on `127.0.0.1`; image size printed.

### 12.3 Phase B and S: foundations

**B1 Contract snapshot.** Branch `ext/b1-contracts`. Deps: none. Migration: `0006_agent_meta.sql`.
- Owns: the migration (view `agent_meta`), `docs/contracts/agent-v1.json`, `tests/db/contract.test.ts`.
  Touches: `lib/sql-sandbox.ts` (`AGENT_VIEWS`), `lib/mcp.ts` (schema text lists `agent_meta`).
- Done when: the snapshot equals `pragma table_info` of every `agent_*` view; a test that recreates one view
  without a column (scratch database) makes the comparison function report it; `select * from agent_meta` works
  through `query_sql`. **Must merge before any milestone with a migration.**

**S1 Fresh-auth gate.** Branch `ext/s1-reauth`. Deps: A1a (test harness only). Migration: none.
- Owns: `lib/auth/reauth.ts`, `src/islands/reauth.tsx`, `tests/unit/auth/reauth.test.ts`. Touches:
  `lib/auth/passkeys.ts` (route `/auth/reauth/options|verify`, user verification required), `src/web/ctx.ts`
  (`requireFreshAuth(c)` returning 403 `{ error: "reauth_required" }`), `src/islands/net.ts` (on that error, run the
  ceremony and retry once).
- Done when: a guarded test action is 403 with a valid session and no marker; 200 within 5 minutes of a verified
  assertion; 403 again after 5 minutes (injected clock); the marker of one owner id is rejected after `RESET_OWNER`.

### 12.4 Phase C: packs, views, owner data

**C1 Pack library.** Branch `ext/c1-packs-lib`. Deps: B1. Migration: `0007_packs.sql` (`pack`, `pack_modified`,
`display`, `alert`, `alert_hash` on `fin_saved_queries`; `pack`, `pack_modified` on `fin_rules`).
- Owns: `lib/packs.ts`, `tests/db/packs.test.ts`, `docs/samples/packs/subscriptions.json`. Touches:
  `lib/saved-queries.ts` (carry `display`, `alert`; title/description caps), `lib/rules.ts` (`listRules` without
  counts + `ruleMatchCounts()` as one statement), `lib/db.ts` (`readonlyQuery` also returns `rows_read` when known).
- Done when tests show: export then import on an empty database gives equal rows; a pack with a write statement, an
  `fin_` reference, an `account_id` rule, a wrong `requires`, an over-long slug or 31 queries is rejected whole with
  nothing written; re-import replaces unmodified rows, skips a modified one and reports it; removal semantics as in
  4.1; imported rows have `expose_as_tool = 0` and `show_on_dashboard = 0`; with 200 rules, `listRules` reads fewer
  than 1,000 rows (`meta.rows_read`, D1 harness).

**C2 Pack UI.** Branch `ext/c2-packs-ui`. Deps: C1, S1. Migration: none.
- Owns: `src/web/pages/settings-packs.tsx`, `src/islands/pack-import.tsx`, `docs/packs.md`. Touches:
  `src/web/actions.ts` (`/actions/pack-preview|import|remove|export`, rule-count button), `settings.tsx` (one line),
  `lib/mcp.ts` (description suffix for pack tools).
- Done when: the sample pack imports through the HTTP actions; the preview response contains each query's SQL,
  first rows and `rows_read`; enabling a pack tool without fresh auth is 403; the MCP tool list shows the suffix;
  a query over the 20k gate cannot be set `show_on_dashboard`.

**C3 Display and pack pages.** Branch `ext/c3-views`. Deps: C2. Migration: none.
- Owns: `src/web/pages/view.tsx`, `src/ui/query-display.tsx`, `tests/unit/query-display.test.ts`. Touches:
  `lib/charts.ts` (bar), `src/web/app.tsx` (route `/views/:pack`), `src/web/shell.tsx` (sidebar entries),
  `src/ui/dashboard-queries.tsx` (use `query-display`).
- Done when: each `display.kind` renders expected markup for a fixture result (snapshot); a `display` naming a
  missing column falls back to a table with a visible note; `/views/<id>` is 404 for an unknown pack and lists the
  sample pack's queries in file order; the page contains no new script tag.

**C4 Owner data.** Branch `ext/c4-data`. Deps: C3. Migration: `0008_data.sql` (`fin_data`, view `agent_data`).
- Owns: the migration, `lib/data.ts`, `tests/db/data.test.ts`, `docs/samples/packs/budget.json`. Touches:
  `lib/packs.ts` (`inputs`), `view.tsx` (form), `actions.ts` (`/actions/pack-inputs`), `lib/sql-sandbox.ts`
  (`AGENT_VIEWS`), `docs/contracts/agent-v1.json`.
- Done when: the budget sample imports, its inputs are saved through the action, and `vs_actual` on demo data
  returns the entered budget; `agent_data.number` is null for non-numeric text; values over 4 KiB are rejected;
  removing the pack deletes its namespace; `fin_data` is not reachable through `query_sql`.

**C5 CSV download.** Branch `ext/c5-csv-download`. Deps: B1. Migration: none.
- Owns: `lib/csv/export.ts`, `tests/unit/csv-export.test.ts`. Touches: `src/web/api.ts`
  (`GET /api/export/transactions.csv` with the page's filters; `GET /api/export/query/:id.csv`), transactions page
  and result table (one link each).
- Done when: output round-trips through `lib/csv/parse.ts`; cells starting with `= + - @` are prefixed to prevent
  spreadsheet formula injection; the routes require the session.

### 12.5 Phase E: ingest

**E1 Ingest core.** Branch `ext/e1-ingest`. Deps: B1. Migration: `0009_ingest.sql` (`fin_connections.ingest_hash`,
unique index).
- Owns: `lib/providers/batch-schema.ts`, `lib/providers/push.ts`, `lib/ingest.ts`, `src/web/ingest-api.ts`,
  `tests/db/ingest.test.ts`. Touches: `lib/providers/types.ts` (`capabilities.pull?`), `lib/providers/index.ts`,
  `lib/sync.ts` (`syncAll` / `runScheduledSync` skip `pull: false`), `src/app.ts` (`isPublicPath`).
- Done when: the demo provider's batch as JSON, posted, yields the same table contents as a direct `applyBatch`;
  a repeat post is idempotent; a wrong token is 401 and writes zero rows (`meta.changes`); an oversized
  `content-length` is 413 before the body is read; transactions posted as two pages both persist; a second request
  that sends `holdings` replaces the first; after `runScheduledSync` the push connection's cursor and
  `last_synced_at` are unchanged and no `fin_sync_runs` row names it; two push connections with the same security
  `externalId` keep separate securities; an `http:` `logoUrl` and an unknown category are stored as null;
  parse + validate of a maximum-size body takes under 50 ms wall on CI (else lower the cap to 200 and say so).

**E2 Ingest UI.** Branch `ext/e2-ingest-ui`. Deps: E1, S1. Migration: none.
- Owns: `src/web/pages/settings-ingest.tsx`, `docs/ingest.md` (with a 20-line Python example). Touches:
  `actions.ts` (`/actions/ingest-create|rotate`), `settings.tsx` (one line).
- Done when: create and rotate are 403 without fresh auth; the token appears once in the create response and never
  in a later page render; after rotate the old token is 401; the page shows a working `curl` line (test executes
  the equivalent request).

### 12.6 Phase F: code plugins

**F1a Plugin tools.** Branch `ext/f1a-plugin-tools`. Deps: C4. Migration: none.
- Owns: `lib/plugin/` (`index.ts`, `registry.ts`, `ctx.ts`), `scripts/gen-plugins.mjs`, `plugins/README.md`,
  `examples/plugins/coffee/index.js`, `tests/unit/plugin-registry.test.ts`, `tests/db/plugin-tools.test.ts`.
  Touches: `.gitignore`, `package.json` (run the generator before build, dev, typecheck, test), `src/worker.ts` and
  `src/node.ts` (register), `lib/mcp.ts` (register `x_*` after `q_*`, hints), `scripts/build-client.mjs` or
  `build-server.mjs` (print per-plugin size).
- Done when: with the example copied into a temp `plugins/`, `x_coffee_habit` is listed and returns rows on demo
  data through the MCP endpoint; a bad id, a wrong `apiVersion` and a colliding tool name are each skipped while the
  app serves; `ctx.data.set` is visible in `agent_data` under `x_coffee`; with zero plugins the Worker bundle grows
  by under 5 KiB gzip; `plugins/.registry.ts` is git-ignored and regenerated.

**F1b Data-driven connect UI.** Branch `ext/f1b-connect-forms`. Deps: F1a. Migration: none.
- Owns: `src/islands/connect-form.tsx`, `src/ui/provider-forms.tsx`, `tests/unit/connect-forms.test.ts`. Touches:
  `lib/providers/types.ts` (`fields?`, kind `redirect`), `lib/providers/simplefin.ts` (declare fields),
  `src/ui/setup.tsx` and `settings.tsx` (render from data; delete the SimpleFIN island and its label-map entry),
  `src/web/api.ts` (`GET /api/connect/:provider/callback`).
- Done when: SimpleFIN connects through the generic form in the existing SimpleFIN test flow with its island
  removed; a fake `redirect` provider completes begin → callback → `complete` → first sync in a test; Plaid and
  SnapTrade flows are unchanged (existing tests pass).

**F1c Plugin providers.** Branch `ext/f1c-plugin-providers`. Deps: F1b. Migration: none.
- Owns: `examples/plugins/fakebank/index.js`, `tests/db/plugin-provider.test.ts`. Touches: `lib/providers/index.ts`
  (built-ins + registered), `lib/setup.ts`, `lib/plugin/registry.ts`.
- Done when: the example provider appears on the setup page, stores its secret field encrypted, connects through
  the generic form, syncs on a cron tick and can be disconnected; a plugin provider id equal to a built-in's is
  rejected at load.

**F2 Plugin directory and page.** Branch `ext/f2-plugin-dir`. Deps: F1a, A3. Migration: none.
- Owns: `lib/plugin/dir-loader.ts`, `src/web/pages/settings-plugins.tsx`, `tests/server/plugin-dir.test.ts`.
  Touches: `src/node.ts`, `settings.tsx` (one line), `docs/docker.md`.
- Done when: with `OB_PLUGIN_DIR` unset nothing is scanned; with it set, an `.mjs` plugin's tool is callable; a
  file that throws on import is listed with its error and the server still starts; the page lists both.

**U1 Update workflow.** Branch `ext/u1-update-workflow`. Deps: F1a. Migration: none.
- Owns: `.github/workflows/update.yml`, `scripts/check-user-paths.mjs`, `tests/unit/update-merge.test.ts`.
  Touches: `.github/workflows/ci.yml` (run the path check on pull requests), `README.md` and `docs/setup.md`
  (replace the "Sync fork" advice).
- Done when: a test builds a temp git repository from the working tree, commits `plugins/coffee/` on a "user"
  branch, makes an unrelated upstream commit and merges with no conflict and the plugin intact; the path check
  fails a diff that adds `plugins/foo/` and passes one that edits `plugins/README.md`.

**F3 Plugin event handlers.** Branch `ext/f3-plugin-events`. Deps: D2. Migration: none.
- Touches: `lib/events.ts` (dispatch to `on` handlers in the drain), `lib/plugin/`. Owns: `tests/db/plugin-events.test.ts`.
- Done when: a handler receives the same envelope a JSON endpoint would; one that throws and one that never
  resolves leave the drain's other deliveries and the sync result unchanged and are logged.

### 12.7 Phase D: events

**D0 Status and post-apply refactor.** Branch `ext/d0-sync-hooks`. Deps: E1. Migration: none.
- Touches: `lib/sync.ts` (`setConnectionStatus`, `afterApply`), `src/web/api.ts`, `lib/csv/import.ts`,
  `lib/ingest.ts` (call sites). Owns: `tests/db/sync-hooks.test.ts`.
- Done when: no file except `lib/sync.ts` writes `fin_connections.status` (a grep test); each of the five paths
  reports the correct previous status exactly once per transition and nothing when unchanged; all existing sync
  tests pass unmodified.

**D1 Events core.** Branch `ext/d1-events-core`. Deps: D0. Migration: `0010_events.sql` (`first_seen_at` + index
`(first_seen_at, id)`, `fin_endpoints`).
- Owns: `lib/events.ts` (types, envelope, selection, `drain(send)` with an injected sender),
  `docs/contracts/events-v1.json`, `src/web/drain-api.ts` (`POST /api/cron/drain`, derived bearer),
  `tests/db/events.test.ts`. Touches: `lib/sync.ts` (`first_seen_at` in the insert; trigger from `afterApply`),
  `wrangler.jsonc` (hourly cron), `src/app.ts` (`scheduled` branches on the cron expression),
  `lib/runtime/scheduler.ts` (hourly drain).
- Done when, with `tests/helpers/fake-provider.ts`: an incremental sync yields exactly the newly inserted rows; a
  batch of 400 rows dated 60 to 400 days back yields none; a re-synced existing row yields none; rows arrive in
  `(first_seen_at, id)` order across two drains of 100; a failing sender leaves the watermark and the next drain
  re-sends the same rows; envelopes validate against the JSON Schema; with zero endpoints a sync does one extra
  statement reading 0 rows and makes no self-request; a throwing `afterApply` step does not change the sync result.

**D2 Delivery.** Branch `ext/d2-delivery`. Deps: D1. Migration: none.
- Owns: `lib/events-send.ts` (signing, formats, presets, timeout, failure accounting), `tests/unit/events-send.test.ts`.
- Done when: the signature matches the published Standard Webhooks test vector and verifies in an independent
  implementation in the test; `text` + each preset produces the documented body for each event type; a 500 then a
  200 delivers the same `webhook-id` twice; 20 failures or one 410 disable the endpoint; a redirect is a failure;
  an `http:` URL is refused in Workers mode and allowed in Node mode; at most 10 sends per drain.

**D3 Endpoint UI.** Branch `ext/d3-endpoints-ui`. Deps: D2, S1. Migration: none.
- Owns: `src/web/pages/settings-data-flow.tsx` (the "Data in and out" panel: endpoints, ingest tokens, annotate
  grants, enabled pack tools), `docs/events.md`. Touches: `actions.ts` (`/actions/endpoint-save|delete|test|replay`),
  `settings.tsx`.
- Done when: save is 403 without fresh auth; the secret and the full URL appear once and never in a later render;
  "Send test" delivers `ping`; "replay 7 days" re-sends rows first seen in that window; an 11th endpoint is refused.

**D4 Alert queries.** Branch `ext/d4-alerts`. Deps: D3, C4. Migration: none (columns from 0007).
- Touches: `lib/events.ts` (run flagged queries in the post-sync drain, hash compare, emit `query.matched`),
  `lib/packs.ts` and query form (flag, 5-query limit, 20k gate). Owns: `tests/db/alerts.test.ts`.
- Done when: the budget pack's `over` query emits once when it first returns rows, not again while unchanged, again
  when the rows change, and nothing when empty; a failed delivery leaves the hash so the next sync retries; a sixth
  alert is refused; a `text`/ntfy endpoint receives the one-line summary.

### 12.8 Phase G: annotate

**G1 Annotate scope.** Branch `ext/g1-annotate`. Deps: D3. Migration: none.
- Owns: `lib/annotate.ts`, `tests/db/annotate.test.ts`, `examples/categorizer/README.md` (receiver that verifies
  the signature, calls an LLM, calls the tool). Touches: `src/app.ts` (scopes), `src/authorize.ts` and the consent
  page (checkbox, fresh auth), `src/mcp-endpoint.ts` / `lib/mcp.ts` (register the tool only for callers with the
  scope), `lib/auth/grants.ts` (show scope).
- Done when: a `mcp:read` grant and the static token do not see the tool and get an error calling it; with the
  scope, default mode fills only rows with no user and no rule category; `overwrite` changes one; an unknown
  category rejects that item only; 101 items are refused; `agent_transactions.category` reflects the write; a test
  enumerates every registered MCP tool and asserts none can create an endpoint, a token or a grant.

Later, unscheduled: Vercel + Turso; plugin-owned tables; MCP prompts in packs; CSV mapping presets in packs;
`save_query` for agents under the annotate scope; FX rates as the first `agent_data` consumer.

### 12.9 Owner reprioritization (plugins first)

The owner wants the plugin system proven next with a real plugin (home value via Zillow-style estimates). Revised
order: **A1a, B1** → A1b, A1c, A2, S1, **C4a** → A3, **F1a** → **F1b** → **F1c** → **Z1 (RentCast)** → L1 → **P1** → K1 → C1 → C2 → C3 → C4b,
C5 → E1 → E2 → F2, U1 → D0 → D1 → D2 → D3 → D4 → F3 → G1.

- **C4a Owner data core.** Branch `ext/c4a-data-core`. Deps: B1. Migration: `0008_data.sql` (`fin_data`, view
  `agent_data`). Owns: the migration, `lib/data.ts`, `tests/db/data.test.ts`. Touches: `lib/sql-sandbox.ts`
  (`AGENT_VIEWS`), `docs/contracts/agent-v1.json`. Done when: namespaced get/set/delete/list work; `agent_data.number`
  is null for non-numeric text; values over 4 KiB are rejected; deleting a namespace removes it; `fin_data` itself
  is not reachable through `query_sql` but `agent_data` is. **C4b** = the remainder of C4 (pack inputs, budget
  sample) after C3. F1a now depends on C4a instead of C4.
- **Z1 RentCast plugin.** Branch `ext/z1-rentcast`. Deps: F1c. Migration: none. Owns: `examples/plugins/rentcast/`
  (index.js, README.md), `tests/db/plugin-rentcast.test.ts`. A provider plugin (owner decision: RentCast, the free
  home-value AVM API at api.rentcast.io; header `X-Api-Key`). Connect form fields: API key (secret) and one or more
  property addresses. Each property becomes an account (type `other`, subtype `real_estate`) whose balance is the
  latest value estimate (`GET /v1/avm/value?address=...`), with balance history from syncs; optional rent estimate
  (`/v1/avm/rent/long-term`) stored via `ctx.data`. Budget: RentCast free tier is 50 requests/month, so sync each
  property at most once per 7 days unless forced, and show remaining-budget errors clearly. Also an
  `x_rentcast_property` MCP tool returning the latest estimate, range (low/high) and comparables count. Done when,
  with fetch stubbed: a property connects, syncs a value into the account and balance history, appears in net worth;
  a second sync within 7 days makes no HTTP call; 401/429 surface as connection errors; the plugin needs no core
  edits. Verify the exact response fields against RentCast docs before coding.
- **L1 Local MCP (stdio + localhost).** Branch `ext/l1-local-mcp`. Deps: A2. Migration: none. Owns:
  `src/mcp-stdio.ts`, `tests/server/mcp-stdio.test.ts`, a "Local use" section in `docs/docker.md` (or README until A3).
  Touches: `src/node.ts` (subcommand dispatch), `scripts/build-server.mjs`. Two ways for local agents with no
  public HTTPS and no OAuth: (1) **stdio**: `node dist/server.mjs mcp` (and `docker exec -i openbursar node
  server.mjs mcp`) serves the same `buildServer()` tools over the MCP stdio transport against the local database —
  for Claude Desktop / Claude Code `command` configs; logs go to stderr only; it must work while the HTTP server is
  running (SQLite WAL, busy_timeout) and must never run the scheduler. (2) **localhost HTTP**: `/api/mcp` accepts
  the static `MCP_TOKEN` bearer (already supported) — document `claude mcp add --transport http ... --header`.
  Done when: a test spawns the stdio subcommand, completes `initialize`, `tools/list` and an `overview` call over
  stdin/stdout on a demo database while a server process holds the same file; nothing but JSON-RPC is written to
  stdout; `query_sql` still uses the read-only path (A1c); README/docs show copy-paste config for Claude Desktop
  (`claude_desktop_config.json`) and Claude Code.
- **P1 Plugin sources outside the repo.** Branch `ext/p1-plugin-sources`. Deps: F1c. Migration: none. Owner decision:
  plugins can live in their own repos and nothing about them needs committing to the user's copy. `scripts/gen-plugins.mjs`
  merges three sources: (1) `plugins/*/` folders (as today); (2) a git-ignored `plugins.local.json` mapping id → local
  path (`"../plugin-rentcast"`) or pinned ref (`"github:owner/repo#<40-char sha>"`, optional `sha256`); (3) the
  `OB_PLUGIN_SOURCES` env/build variable (`id=ref,id=ref`) for Cloudflare Workers Builds and CI where local files don't
  exist. Remote refs must be pinned to a full commit SHA, are fetched as tarballs into git-ignored `plugins/.vendor/`, and
  are cached by SHA. Duplicate ids across sources are an error. Done when: each source type loads a plugin in a test
  (remote fetch stubbed); an unpinned ref (branch/tag) is rejected; a sha256 mismatch fails the build; the generated
  registry is identical across runs; docs explain which source fits which deploy target.
- **K1 Custom categories.** Branch `ext/k1-categories`. Deps: B1. Migration: `0011_categories.sql`. Owner-defined
  categories (table + settings UI + rules/packs accept them); built-in 17 remain the defaults.

## 13. Open questions

1. **Owner-defined categories.** DECIDED (owner): yes. Owners can define their own categories; packs may declare
   them. Milestone K1.
2. **A separate slot for machine guesses** (`category_auto`, user > rule > auto > provider) instead of writing
   `category_user`. Proposed: not yet; add with a test if bulk categorizers make "which of these did I choose"
   matter.
3. **Scripts and the annotate scope.** DECIDED (owner): issue plain tokens. A headless categorizer can use a
   static bearer token scoped to annotate (created behind the fresh-auth gate, hashed at rest, revocable). G1.
4. **Device checks before the Docker docs promise them:** Safari with cookies on `http://localhost`; claude.ai
   with a Tailscale Funnel hostname; whether the Claude Desktop app can reach a localhost connector.
5. **Is a Deploy-button copy a fork?** Decides how the README words updates; the workflow in U1 works either way.
6. **D1 export to Docker and back**, end to end.
7. **Community listing.** Proposed: `docs/community.md`, one line per entry, added by pull request; packs must pass
   `parsePack` in CI; the maintainer checks the no-money-movement rule. No in-app catalog.

## 14. Review response

Findings of `docs/extensibility-review.md`. "Accepted" means the text above now says it.

| # | Finding | Response |
|---|---|---|
| 1 | OAuth provider needs a `cloudflare:workers` alias on Node | Accepted: 10.1, A1a, A1b. Open question closed. |
| 2 | Cron would sync and wipe push connections | Accepted: `capabilities.pull`, section 6, E1 condition. |
| 3 | Ingest paging contradicts replace semantics | Accepted: paging rules in section 6, E1 tests. |
| 4 | Connect UI is hardcoded; two config systems | Accepted: F1b before F1c, one `ConfigField[]`. |
| 5 | Ingest rate limiter | Accepted: removed; hash lookup, zero writes on failure. |
| 6 | No single hook for status | Accepted: D0. |
| 7 | Pack upgrade vs unique slug; length caps | Accepted: `pack_modified`, caps in 4.1. |
| 8 | Packs multiply row reads | Accepted: lazy rule counts, `rows_read` gate, defaults off (4.3, C1, C2). |
| 9 | Localhost and Claude Desktop | Accepted: column split in 10.1, marked verify. |
| 10 | zod in plugin tools | Accepted: `QueryParam[]`, zero-import plugins. |
| 11 | Outbox → watermark | Accepted: section 5. |
| 12 | Date window instead of first-sync rule | Accepted for the 30-day window. **Rejected: the 500-row cap with `transactions_truncated`** — the window already bounds the backlog and the watermark drains it in order; a cap would need skip logic the watermark otherwise avoids. |
| 13 | Do not deliver inside the sync's `waitUntil` | Accepted: self-request to `/api/cron/drain`. |
| 14 | Cut patches; one annotate path | Accepted: section 7, G1; no new columns. |
| 15 | Text presets | Accepted: section 5, D2. |
| 16 | Build-time registry; `OB_PLUGIN_DIR` unset by default | Accepted: 8.2. |
| 17 | Assorted cuts; explicit `sync.completed` payload | Accepted, all of them. |
| 18 | Display hints and pack pages | Accepted: 4.1, C3. |
| 19 | Owner-entered data | Accepted: `fin_data` / `agent_data`, pack inputs, `ctx.data` (C4). |
| 20 | Query-driven alerts | Accepted: `query.matched`, D4. |
| 21 | Decide custom categories before the format freezes | **Partly rejected:** no decision is needed to freeze — the format declares category an open key and v1 accepts only `CATEGORIES`; widening later is additive. Left as open question 1. |
| 22 | CSV download in core; MCP prompts later | Accepted: C5; prompts listed under later. |
| 23 | Fresh passkey assertion for egress and write channels | Accepted: section 9, S1, used by C2, E2, D3, G1. |
| 24 | Wider pack prompt injection | Accepted except one item. **Rejected: refusing queries whose select list is only string literals** — trivially bypassed (`'x' || ''`), so it is code that adds no barrier; the preview's sample rows are the control. |
| 25 | Ingest input hygiene, parse cost | Accepted: section 6, E1 timing condition. |
| 26 | `openWorldHint` on plugin tools | Accepted: 8.1. |
| 27 | `query_sql` can hang Node | Accepted: A1c. |
| 28 | Wall-clock timer on a laptop | Accepted: staleness-based scheduler, A2. |
| 29 | Who Docker is for | Accepted: three paths, loopback publish. |
| 30 | Image details | Accepted: node healthcheck, uid message, named volume, bounded provider cache via `BASE_URL`. |
| 31 | User-owned files, Sync fork | Accepted: U1, 8.2. |
| 32 | Phase order and sizing | Accepted: section 12 (splits, branches, owned files, migration numbers, order with Events last). |
| notes | touched-id seek wording; shared post-apply step; pending replacement loses annotations; multi-currency | Accepted: D0 `afterApply`, section 5 note, FX under later. |
