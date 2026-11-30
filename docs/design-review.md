# Design review: Open Ledger (first draft)

*Independent review, 2026-11-30. Based on a read of DESIGN.md, README, docs/, the three migrations, `scripts/migrate.mjs`, `lib/*`, `app/api/**` and `proxy.ts`. Nothing was run. `docs/ui-design.md` did not exist yet, and there are no pages in `app/` (no login, auth callback, consent, dashboard or settings), so the UI is reviewed from the docs only.*

Claims about third-party behaviour (Supabase Management API fields, Plaid pricing and approval, Vercel integration behaviour) are from memory and marked **[verify]**. Check each before building on it.

## Top 10 findings, ranked by impact

| # | Finding | Section |
|---|---|---|
| 1 | The first-run path has about 25 user actions, 6 deploy-time fields and 2 terminal commands. It can drop to 1 deploy field and no terminal. | 1 |
| 2 | The setup checklist sits behind login, but login cannot work until Site URL is set. The checklist must be reachable before sign-in. | 2 |
| 3 | There is no way to see the product work before Plaid approval. Ship a demo provider so "Claude answered a question" happens in the first 10 minutes. | 2 |
| 4 | Plaid Production approval is the largest drop-off, and it is outside the project's control. SimpleFIN should be the second provider, soon. | 2, 3 |
| 5 | Ownership is decided by an email claim in the JWT. One Supabase toggle ("Confirm email" off) turns that into full account takeover. Bind ownership to user id. | 5 |
| 6 | Primary keys are raw Plaid ids. Changing that after real data exists is the one expensive migration. Do it now. | 3 |
| 7 | Syncs that arrive while the lease is held are dropped. This will lose the historical backfill on the first link. | 5 |
| 8 | There is no route that calls Plaid `/item/remove`. Users keep paying for items they "removed". `refresh` also calls a per-call billed endpoint. | 5 |
| 9 | One primitive, a named read-only SQL query over `agent.*`, can serve custom MCP tools, dashboard widgets and alerts. Build the extension system around it. | 4 |
| 10 | The Deploy button makes a clone, not a fork, so there is no update path. Extensions make this worse unless user code lives in files upstream never touches. | 1, 4 |

---

## 1. Simplicity

### What a new user handles today

| Stage | Actions | Secrets or values handled |
|---|---|---|
| Accounts | Plaid, GitHub, Vercel (Supabase comes through Vercel) | 3 sign-ups |
| Deploy form | 6 fields | `PLAID_CLIENT_ID`, `PLAID_SECRET`, `PLAID_ENV`, `OWNER_EMAILS`, `TOKEN_ENC_KEY`, `CRON_SECRET` |
| Terminal | `openssl rand -hex 32` twice | Windows has no `openssl` by default |
| Supabase dashboard | 5 settings on 2 pages: Site URL, redirect URL, enable OAuth server, authorization path, dynamic client registration | none |
| App | sign in by email, link a bank | none |
| Claude | add connector, paste URL, approve | MCP URL |
| Go to Production | request access, swap `PLAID_SECRET`, change `PLAID_ENV`, maybe set `PLAID_REDIRECT_URI` and register it at Plaid, redeploy, delete Sandbox items, re-link | 2 to 3 env edits and a redeploy |

That is roughly 25 actions, and a mistake in any Supabase setting produces an error that does not name the setting.

### Target: 1 deploy field, no terminal

| Value | Today | Proposal |
|---|---|---|
| `OWNER_EMAILS` | deploy form | Keep. It is the only deploy-time prompt. |
| `TOKEN_ENC_KEY` | user runs `openssl`, must back it up | Remove as a required value. Derive the key with HKDF from a secret the Supabase integration already injects (`SUPABASE_SECRET_KEY` or the service-role key). Allow an optional `APP_SECRET` override. |
| `CRON_SECRET` | user runs `openssl` | Make it optional. Without it, the cron route runs only if no cron sync ran in the last 6 hours and returns no data. |
| `PLAID_CLIENT_ID`, `PLAID_SECRET`, `PLAID_ENV` | deploy form | Move into the app. The setup wizard stores them encrypted in a `fin.provider_config` table. |
| agent_reader password | HMAC of `TOKEN_ENC_KEY` | Keep the derivation, but from the same HKDF root. |
| `MCP_TOKEN`, `BASE_URL`, `PLAID_REDIRECT_URI`, `PLAID_COUNTRY_CODES` | optional env | Leave as is, or move the Plaid ones into provider config. |

Notes on each change:

- **Deriving the encryption key.** The threat the key covers is a leaked database dump. A key derived from a Vercel env var still covers that. The cost is that rotating the Supabase key invalidates stored Plaid tokens. That is acceptable if the app shows "reconnect needed" instead of throwing in `decrypt`. It also removes the "back this up" warning, which is frightening and hard for non-experts to act on.
- **Vercel cannot generate random env values at deploy time [verify].** That is why derivation, not generation, is the route to zero secrets.
- **Unauthenticated cron.** Vercel sends `Authorization: Bearer $CRON_SECRET` only when the user has set that variable, so the secret cannot be derived. A sync that anyone can trigger at most once per 6 hours costs nothing meaningful, as long as the response body is empty.
- **Plaid keys in the app.** This is the largest win. Sandbox to Production becomes a form, not two env edits and a redeploy. It also makes the deploy work with no Plaid account at all, which the demo mode in section 2 needs. It is also what a multi-provider design requires anyway.

### Supabase Auth settings: can they be automated?

- **The Management API can probably set all five.** `PATCH /v1/projects/{ref}/config/auth` takes `site_url` and `uri_allow_list`, and I expect it exposes the OAuth server flags too (enabled, dynamic registration, authorization path) **[verify the field names]**.
- **It needs a personal access token**, which is account-wide. The app should use it once in the wizard and never store it, then tell the user to revoke it.
- **Recommendation: verified manual steps by default, automation as an option.**
  - Default: three deep links, each with a live check. The app can detect the OAuth server and dynamic registration by fetching `<SUPABASE_URL>/auth/v1/.well-known/oauth-authorization-server` and looking for `registration_endpoint`. A green tick that the app verified itself is worth more than automation that sometimes fails.
  - Optional: "Do it for me", with a pasted token.
- **Check first whether the Vercel Marketplace integration already sets Site URL [verify].** If it does, two of the five settings disappear.

### Moving parts: keep, cut or change

| Part | Verdict | Why |
|---|---|---|
| Migrations at build | Keep, with two guards | Run only when `VERCEL_ENV=production`, otherwise every preview build migrates the production database. Take `pg_advisory_lock` so two builds cannot race. |
| Separate `agent_reader` login | Keep | DESIGN.md says `SET LOCAL ROLE` on the main connection. The code's choice of a separate login is the correct one: under `SET ROLE`, a query can call `set_config('role', ...)` and then reach `fin.*` through `query_to_xml`. Update DESIGN.md to match. Its weak point is that it is untested through Supavisor; see section 5. |
| `proxy.ts` | Keep | 26 lines, and `@supabase/ssr` needs it for cookie refresh. |
| Daily cron | Keep | It is the only source of history. |
| `fin.members` | Keep, and make it the authority | See section 5. |
| `MCP_TOKEN` | Keep | It is the only fallback if the beta OAuth server misbehaves. |
| Built-in OAuth server "behind a flag" | Cut from the docs | DESIGN.md says it is drafted in `app/oauth/*`. That directory does not exist. Don't carry a second OAuth implementation. |
| Recurring-stream sync | Defer | Plaid bills Recurring Transactions as its own product **[verify]**. The cron calls it for every item every day. |
| `get_portfolio_history`, `get_investment_activity`, `find_recurring` | Defer the tools, keep the views | `query_sql` covers them. Fewer tools means less to test against real Plaid. |
| Hand-written `SQL_SCHEMA` string in `lib/mcp.ts` | Replace | Generate it from `information_schema` plus `comment on` text. It will drift otherwise, and extensions need it generated (section 4). |

### Updates are unsolved

- The Deploy button creates a **clone**, not a fork **[verify]**, so GitHub's "Sync fork" button is not available.
- Ship a small GitHub Action in the template that merges upstream on a schedule or on demand and opens a pull request.
- This only works if users never edit files upstream also edits. That constraint shapes the extension layout in section 4.

### Doc drift to fix

- README says 11 tools; DESIGN.md lists 10.
- DESIGN.md says RLS policies let members read; the schema has no policies.
- DESIGN.md names `scripts/migrate.ts`; the file is `migrate.mjs`.
- `docs/plaid.md` says the app avoids per-call billed endpoints; `refresh` calls `/transactions/refresh`.

---

## 2. Ease of use: the first-run journey

### Walkthrough, with where people stop

1. **README, "Get Plaid keys" is step 1.** A new user must create a Plaid developer account before seeing anything. Many will stop here. *Fix: make Plaid step 4, after the app is running on demo data.*
2. **Deploy form.** Six fields, two needing a terminal. *Fix: section 1.*
3. **First build.** If the Supabase integration has not finished provisioning, `migrate.mjs` fails with a raw connection error. *Fix: catch it and print one sentence saying what to do.*
4. **First visit.** This is the worst point in the flow.
   - The user must sign in to see the checklist.
   - Sign-in sends a magic link. Until Site URL is set, the link redirects to `localhost:3000` **[verify the integration default]**.
   - So the instructions for fixing login are behind login.
   - *Fix: a public `/setup` page that works while `fin.members` is empty. It shows no data, only the checks and deep links.*
5. **Email delivery.**
   - Supabase's built-in mailer is rate-limited to a few messages an hour, and it only delivers to members of the Supabase organization **[verify]**. A partner listed in `OWNER_EMAILS` will never receive a link.
   - Magic links fail when opened on a different device or pre-fetched by a mail scanner.
   - *Fix: use a 6-digit code typed into the page. That needs the email template to include the token, which is one more Supabase setting, so fold it into the automated path. Document custom SMTP for a second household member.*
6. **Connect an account in Sandbox.** This works, but it shows fake banks. The user learns nothing about whether their own bank is supported.
7. **Add the connector in Claude.** This needs dynamic client registration to be on. If it is off, Claude shows a generic connection error. *Fix: the checklist's live check from section 1, and a "Test MCP connection" button that runs the same discovery calls a client would.*
8. **Sandbox to Production.** This is the largest drop-off and the docs give it ten lines.
   - Plaid asks for a company profile, a use-case description and, for OAuth banks such as Chase or Schwab, a separate registration that can take weeks **[verify current process]**.
   - Each connected item may be billed monthly per product **[verify]**.
   - The user must then edit env vars, redeploy, delete Sandbox items and link again.
   - *Fix: expand `docs/plaid.md` into a real guide with screenshots and suggested wording for the application. State realistic waiting times and costs before the user starts.*

### What the in-app setup should do

- **Run before login**, on `/setup`, until the first owner exists.
- **Check, don't instruct.** Each row is a test the app runs itself, with a pass or fail and a link to the exact page that fixes it:
  - database reachable and migrated
  - `agent_reader` can log in and run `select 1`
  - auth server reachable, OAuth server on, dynamic registration on
  - base URL matches the URL the user is visiting
  - provider keys valid (one cheap API call)
  - webhook reachable from outside
- **Start with demo data.** One button loads the existing `seed-demo` data as a "Demo" connection. The user can then add the Claude connector and ask a real question in the first 10 minutes. Mark demo data clearly in the UI and in `overview`, and remove it with one click.
- **Detect the Plaid environment.** Try the pasted secret against Sandbox, then Production. Don't ask.
- **End with a prompt to paste into Claude**, such as "Give me an overview of my finances", and show the last MCP call the server received so the user can see it worked.
- **Show sync progress after linking.** Today the first sync runs in `after()` with no feedback. The user sees an empty dashboard for some minutes and assumes it is broken.

### Other points

- Tell users plainly what this costs per month at Plaid for a typical household, with a worked example.
- Supabase pauses free projects after a period of inactivity **[verify whether the daily cron's queries count as activity]**.
- Linking the same bank twice creates two items and double-counts every balance. Check the institution id in the Link success callback and offer update mode.

---

## 3. Generalizability

### How hard-wired is Plaid?

| Layer | Coupling | Detail |
|---|---|---|
| Schema | High | `items.plaid_item_id`, `access_token_enc`, `tx_cursor`. `accounts.id` and `transactions.id` are raw Plaid ids. |
| `lib/sync.ts` | Total | Fetching, normalizing and writing are interleaved in every function. |
| `lib/mcp.ts` | Leak | `refresh` decrypts tokens and calls Plaid directly. |
| Routes | High | `/api/plaid/*`. The exchange route hard-codes `CountryCode.Us`. |
| Categories | Medium | Plaid's taxonomy strings are the category values. `NOT_TRANSFER` in `queries.ts` matches Plaid literals. |
| Recurring | Total | Only Plaid's detection. |
| Views, queries, MCP tools | Low | The read side is nearly provider-neutral already. |

The read side is fine. The work is a schema rename and splitting `sync.ts` in two.

### Do now, before real data exists

- **Internal primary keys.** `accounts.id` and `transactions.id` become UUIDs, with `unique (connection_id, external_id)`. Two providers can otherwise collide, and a re-linked Plaid item gets new account ids, which orphans history. This is the only change that is expensive later.
- **Rename `fin.items` to `fin.connections`:**

```sql
create table fin.connections (
  id uuid primary key default gen_random_uuid(),
  provider text not null,              -- 'plaid' | 'simplefin' | 'csv' | 'manual' | 'demo'
  external_id text,                    -- provider's id for this connection
  institution_name text,
  secret_enc text,                     -- provider credential, encrypted; null for csv/manual
  cursor jsonb,                        -- opaque to core
  status text not null default 'ok',   -- ok | needs_reauth | error
  expires_at timestamptz,              -- EU consents expire
  error text, sync_lock_until timestamptz, sync_requested_at timestamptz, last_synced_at timestamptz,
  unique (provider, external_id)
);
```

- **Add `raw jsonb`** to transactions and accounts. Provider-specific fields survive without schema changes, and extensions can read them.
- **Add `is_transfer boolean`** to transactions, set by the provider or by rules. Queries stop matching Plaid strings.

### Provider interface

The rule that keeps this small: **a provider fetches and normalizes; it never touches the database.** Core owns the lease, id mapping, upserts, snapshots, rules, hooks and the sync log.

```ts
// lib/providers/types.ts
export interface Provider<Config = unknown> {
  id: string;                                   // "plaid"
  name: string;                                 // "Plaid"
  capabilities: {
    transactions: boolean; holdings: boolean; investmentTransactions: boolean;
    webhooks: boolean;                          // false => polled by cron only
    historyDays?: number;                       // shown in the connect UI
  };
  config?: z.ZodType<Config>;                   // keys the user types in the wizard; stored encrypted

  /** How the UI starts a connection. */
  connect:
    | { kind: "widget"; begin(ctx: Ctx<Config>, input: { connectionId?: string }): Promise<{ token: string }> }  // Plaid Link, Teller Connect
    | { kind: "redirect"; begin(ctx: Ctx<Config>, input: { returnUrl: string }): Promise<{ url: string }> }      // Enable Banking
    | { kind: "token" }                         // SimpleFIN: user pastes a setup token
    | { kind: "upload"; accept: string[] }      // CSV, OFX
    | { kind: "none" };                         // manual, demo

  /** Turn whatever the connect step produced into a stored connection. */
  complete(ctx: Ctx<Config>, payload: unknown): Promise<{
    externalId: string; institution?: string; secret?: string; expiresAt?: Date;
  }>;

  /** Fetch everything new since `cursor`. Must be safe to call twice with the same cursor. */
  sync(ctx: Ctx<Config>, conn: { externalId: string; secret?: string; cursor: unknown }): Promise<SyncBatch>;

  webhook?(ctx: Ctx<Config>, req: Request): Promise<{ externalId: string; action: "sync" | "needs_reauth" | "ok" } | null>;
  disconnect?(ctx: Ctx<Config>, conn: { externalId: string; secret?: string }): Promise<void>;
}

export type SyncBatch = {
  accounts: AccountIn[];                        // always the full current list, with balances
  transactions?: { upsert: TxIn[]; removeExternalIds?: string[] };
  holdings?: HoldingIn[];                       // full current positions; core snapshots them
  investmentTransactions?: InvTxIn[];
  cursor: unknown;
  status?: "ok" | "needs_reauth";
  warnings?: string[];
};

export type TxIn = {
  externalId: string; accountExternalId: string;
  date: string; amount: number;                 // negative = money out; the provider flips signs
  currency: string | null; description: string; merchant?: string;
  category?: string; isTransfer?: boolean; pending?: boolean; raw?: unknown;
};
```

- **Routes become generic:** `/api/connect/[provider]/begin`, `/complete` and `/api/webhooks/[provider]`.
- **`refresh` becomes** "run `sync` for each connection". The paid Plaid refresh call moves into the Plaid provider behind a setting that is off by default.
- **`sync.ts` shrinks** to the lease, `applyBatch(conn, batch)` and the sync log. The Plaid code moves to `lib/providers/plaid.ts` mostly unchanged.

### How each provider fits

| Provider | Connect | Sync | Things to know |
|---|---|---|---|
| Plaid | widget | cursor and webhooks | As today. |
| Demo | none | generates data | `seed-demo` as a provider. It is also the reference implementation and the test fixture. |
| Manual | none | no-op | Accounts and balances typed in the UI: house, car, pension. Almost free once the interface exists. |
| CSV, OFX | upload | parses the file once | `externalId` is a hash of date, amount, description and a row counter. OFX has a real id. Needs a column-mapping screen. |
| SimpleFIN | token | polled daily, no cursor needed | About $15 a year, no approval process, read-only by design **[verify price]**. Limited history and about one update a day. No category data, so rules matter. |
| Teller | widget | polled | US only. Needs a client certificate for mTLS, which is awkward but possible in a serverless function. |
| Enable Banking | redirect | polled | EU. Consent expires after 90 to 180 days, hence `expires_at`. GoCardless Bank Account Data stopped taking new sign-ups in 2025 **[verify]**, so don't target it. |

**Recommended order:** Plaid and Demo in v0.1. Manual and CSV in v0.2. SimpleFIN in v0.2 or v0.3, and treat it as the recommended path for users who cannot get Plaid Production. Leave Teller and the EU to contributors, with the interface as the invitation.

### Categories

- Keep Plaid's primary category list (about 16 values) as the canonical vocabulary. Document it as Open Ledger's own.
- Providers that have no categories return none, and rules fill them in (section 4).
- Store three values so a re-sync never erases a user's choice:

```sql
alter table fin.transactions
  add column category_provider text,   -- from the provider, overwritten on sync
  add column category_rule text,       -- from rules, recomputed
  add column category_user text;       -- set by hand, never overwritten
-- agent.transactions exposes coalesce(category_user, category_rule, category_provider) as category
```

### Multi-currency

- Today every sum ignores currency. A household with a EUR and a USD account gets a wrong net worth with no warning.
- **v0.1, minimum:** add `fin.settings.base_currency`. Group `net_worth_daily` and the spending totals by currency. When more than one currency is present, `overview` returns one total per currency and says so. Being correct and split is better than converted and wrong.
- **Later:** `fin.fx_rates(date, currency, rate)` filled by a daily fetch from a free source such as the ECB. Views gain `amount_base`. This is a good first-party extension, since it needs a migration, a daily hook and a view.

### Non-US users

- `CountryCode.Us` is hard-coded in the exchange route although `PLAID_COUNTRY_CODES` exists.
- `language: "en"` is hard-coded in Link.
- **All dates are UTC.** A sync at 8pm New York time writes tomorrow's snapshot, and "month to date" rolls over at the wrong hour. Add `fin.settings.timezone` and use it in `today()` and in `overview`. This affects US users too.
- Number and date formatting in the dashboard should follow the browser locale.

### Hosting beyond Vercel

| Dependency | Portable? | Cost to support |
|---|---|---|
| Postgres | Almost | `0001_schema.sql` revokes from `anon` and `authenticated`, which fails on plain Postgres. That breaks the README's own local-dev steps. Wrap it in a role-exists check. |
| Supavisor username format | Yes | `db.ts` already falls back to a plain role name. |
| Vercel Cron | Yes | Any scheduler can call the route. |
| `after()`, `maxDuration` | Yes | Both work under `next start`. |
| Supabase Auth, login and OAuth 2.1 | **No** | This is the real lock-in. |

- **Plain Postgres: yes, support it.** It costs a few lines and makes local development and tests work.
- **Docker without Supabase: not for v0.x.** It means owning an OAuth 2.1 server with dynamic registration, or asking users to self-host the whole Supabase stack. The first is the security-critical code the design deliberately avoided. The second is about ten containers.
- **Keep the seam.** Auth is already confined to `getOwner()` and `verifyBearer()`. Keep it that way so a contributor can add another auth backend without touching the rest.
- A `Dockerfile` that runs the app against a hosted Supabase project is cheap and satisfies most "I don't want Vercel" requests.

---

## 4. Extension system

### Constraints that decide the design

- Every user owns a git repository and a serverless deployment. There is no runtime plugin loading: no writable disk, and running code stored in the database would be reckless.
- So code extensions mean a commit and a redeploy. Non-experts will not do that.
- Therefore the system needs **two tiers**: a no-code tier stored in the database, and a code tier in the repository.
- Most requests ("add a tool for X", "show me Y on the dashboard", "tell me when Z") are read-only questions about data. The no-code tier should cover those.

### The contract: `agent.*`

Everything else rests on this, so define it first.

- `agent.*` views are the only public data API. Extensions, custom tools, widgets and `query_sql` read them. Nothing outside core reads `fin.*`.
- **Additive changes only** within a major version: new views and new columns. Renames and removals need a major bump and a deprecation period.
- `agent.meta` exposes `schema_version`, `base_currency` and `timezone`.
- **Self-documenting.** Every view and column gets a `comment on`. The `query_sql` tool description is generated from the catalog at startup. Extension views then document themselves to agents with no extra work.

### Tier 1: saved queries (no code, in v1)

One primitive: **a named, parameterized, read-only SQL query that runs as `agent_reader`.**

```sql
create table fin.saved_queries (
  id text primary key,                 -- 'dining_by_weekday'
  title text not null,
  description text not null,           -- shown to agents as the tool description
  sql text not null,                   -- uses :name placeholders
  params jsonb not null default '{}',  -- { "months": { "type": "integer", "default": 3, "description": "..." } }
  as_tool boolean not null default true,
  widget jsonb,                        -- { "kind": "stat" | "table" | "line" | "bar", "x": "...", "y": "..." } or null
  source text not null default 'user'  -- 'user' | extension id
);
```

- **As an MCP tool:** each row with `as_tool` registers a tool named `q_<id>`, with an input schema built from `params`. Parameters are bound as values, never spliced into the SQL.
- **As a dashboard widget:** a row with `widget` set renders on the overview page. Four kinds are enough for v1.
- **As an alert (later):** the same row plus a schedule and a destination. "Notify when this query returns a row."
- **Safe by construction.** It goes through the same sandbox as `query_sql`. A bad query can be slow or wrong. It cannot write or read tokens.
- **Shareable.** A saved query is one small JSON or YAML file. A community folder of them is the "extension marketplace" for v1, and it needs no infrastructure.
- **Authoring.** A form in Settings with a "Run" button. Claude can write the SQL with `query_sql` and the user pastes it in. Letting Claude save one directly needs a write tool; see the decisions list.

### Tier 1: categorization rules (no code, in v1)

```sql
create table fin.rules (
  id uuid primary key default gen_random_uuid(),
  priority int not null default 100,
  match jsonb not null,   -- { "merchant_contains": "costco", "amount_lt": 0, "account_id": "..." }
  set jsonb not null      -- { "category": "GROCERIES", "merchant": "Costco", "is_transfer": false, "tags": ["household"] }
);
```

- A small fixed set of match keys. No regular expressions in v1 and no code.
- Applied in core when a batch is written, and by a "re-apply to all" button.
- The result goes to `category_rule`, so the user's manual choice and the provider's value both survive.

### Tier 2: code extensions (in v1, small)

**File layout:**

```
ledger.config.ts            # the user's file. Upstream never edits it after the first commit.
extensions/                 # the user's folder. Upstream ships it empty except for a README.
  budgets/
    index.ts                # default export: defineExtension({...})
    migrations/0001_init.sql
    queries/over_budget.yaml
lib/ext/                    # core: types, registry, runner
lib/providers/              # built-in providers use the same interface
```

```ts
// ledger.config.ts
import { defineConfig } from "@/lib/ext";
import budgets from "./extensions/budgets";
import simplefin from "open-ledger-simplefin";     // an npm package works the same way

export default defineConfig({ extensions: [budgets(), simplefin()] });
```

- **Explicit registration, no scanning.** One import per extension. It is type-checked, it bundles correctly, and folders and npm packages look identical. Auto-discovery would need a code-generation step for little gain.
- **Upstream-safe.** Built-ins are registered inside core. Upstream never changes `ledger.config.ts` or `extensions/`, so the update action in section 1 never conflicts.

**Interface:**

```ts
// lib/ext/types.ts
export interface Extension {
  id: string;                         // [a-z][a-z0-9_]*, unique; used as a prefix everywhere
  version: string;
  migrationsDir?: string;             // .sql files, applied in order, tracked as "<id>/<file>"
  queries?: SavedQuery[];             // or loaded from queries/*.yaml; become tools and widgets
  tools?: Tool[];
  hooks?: Hooks;
  providers?: Provider[];             // section 3
  settings?: z.ZodObject<any>;        // rendered as a form in Settings; stored per extension
}

export interface Tool<A extends z.ZodRawShape = any> {
  name: string;                       // registered as "<id>_<name>"
  title: string; description: string;
  input: A;
  writes?: boolean;                   // default false. true => off until the owner enables it
  run(args: z.infer<z.ZodObject<A>>, ctx: ExtCtx): Promise<unknown>;
}

export interface Hooks {
  /** Before a batch is written. May change category, merchant, isTransfer, tags. Must be fast and must not do I/O. */
  normalizeTransaction?(tx: TxIn, ctx: ExtCtx): TxIn | void;
  /** After commit. Best effort, run with a timeout, failures are logged and never fail the sync. */
  onTransactionsAdded?(e: { connectionId: string; transactions: TxRow[] }, ctx: ExtCtx): Promise<void>;
  onSyncFinished?(e: { kind: string; results: ItemSummary[] }, ctx: ExtCtx): Promise<void>;
  onConnectionStatus?(e: { connectionId: string; status: "ok" | "needs_reauth" | "error" }, ctx: ExtCtx): Promise<void>;
  onDaily?(e: { date: string }, ctx: ExtCtx): Promise<void>;
}

export interface ExtCtx {
  query(sql: string, params?: Record<string, unknown>): Promise<Row[]>;  // read-only, agent.* only
  db: postgres.Sql;                   // full access, for the extension's own schema
  settings: Record<string, unknown>;
  log(msg: string, data?: unknown): void;
  baseUrl: string;
}
```

**How an extension declares each thing:**

| Thing | How | Rules |
|---|---|---|
| MCP tool, read-only SQL | a `queries/*.yaml` file | Sandboxed. Preferred. |
| MCP tool, code | `tools: [...]` | Name is prefixed with the extension id, so it cannot shadow a core tool. `readOnlyHint` is set from `writes`. |
| Migration | `migrations/*.sql` | Owns schema `ext_<id>`. May create views named `agent.<id>_*`. The runner applies each file in a transaction, then rejects it if any new object in `agent` lacks the prefix. Must not alter `fin.*`. |
| Sync hook | `hooks` | Four events and one transform. In-process, no queue. |
| Dashboard widget | `widget:` on a saved query | Four kinds. No React in v1. |
| Dashboard page | not in v1 | See below. |
| Provider | `providers: [...]` | Same interface as the built-ins. |
| Settings | `settings` schema | Stored in `fin.extension_settings(id, values jsonb)`. Secret fields are encrypted. |

**Outgoing webhooks as a built-in extension.** It uses only the public hooks: POST each event as JSON to a URL from its settings, signed with HMAC. That gives users n8n, Zapier, ntfy and Home Assistant with no code, and it proves the hook API is sufficient.

### Safety, stated honestly

- **A code extension is fully trusted code.** It runs with the database owner connection and the process environment. Node on a serverless function has no real sandbox. The docs should say this plainly and not imply isolation.
- What v1 does to make the safe path the easy one:
  - Saved queries and rules cover most needs and **are** sandboxed.
  - `ctx.query` is read-only and is the first thing the docs show. `ctx.db` exists but is described as "for your own schema".
  - Decrypted provider tokens are never passed to hooks or tools.
  - Tools that write are off until the owner turns them on in Settings, and the consent page lists them.
  - Tool names are prefixed, so an extension cannot replace `overview`.
  - Hook failures and timeouts are isolated and recorded in the sync log.
  - Settings shows every installed extension, its version, its tools and its hooks.
- **No money movement stays a project rule**, for extensions in the official list too.
- Prompt injection gets worse as tools are added. A write tool plus transaction text controlled by a merchant is a real path. That is the reason for the `writes` gate.

### In v1 and later

| In v1 | Later |
|---|---|
| `agent.*` contract with generated docs | React widgets and pages, through one catch-all route `app/(dashboard)/x/[ext]/[[...path]]` |
| Saved queries as tools and as 4 widget kinds | Alerts and scheduled reports: saved query, schedule, destination |
| Rules | An event outbox table for reliable delivery and retries |
| Code extensions: tools, 5 hooks, migrations, providers, settings | Write tools for annotations, with their own OAuth scope |
| Outgoing-webhook built-in | An extension index, and install from the UI by opening a pull request |
| `ledger.config.ts` and `extensions/` | Per-extension database roles |

**Not recommended at any point:** code stored in the database, a plugin runtime with its own sandbox, or a hosted registry. Each one costs more than the rest of the project combined.

---

## 5. Correctness and security risks

Ranked. Only the ones that matter.

**High**

1. **Ownership by email claim** (`lib/auth.ts`, `isOwner`). Any Supabase JWT whose `email` is in `OWNER_EMAILS` is an owner. If "Confirm email" is ever turned off, or a provider that does not verify email is enabled, anyone can sign up with the owner's address and read everything.
   - Admit by email only on a first login where the email is confirmed. After that, `fin.members.user_id` is the only authority.
   - Removing an address from `OWNER_EMAILS` does not remove the member today. Add removal to Settings.
2. **Dropped syncs** (`lib/sync.ts`, `syncItem`). A webhook that arrives while the lease is held returns "already in progress" and is forgotten. Plaid sends its historical-update webhook while the first sync is still running, so the backfill waits for the next cron.
   - Set `sync_requested_at` when a sync is skipped. When the holder finishes, it runs again if that is newer than its start.
3. **No item removal.** Nothing calls Plaid `/item/remove`. Deleting a row leaves a billed item at Plaid. v0.1 needs a disconnect route.
4. **`refresh` can cost money.** `/transactions/refresh` is billed per call **[verify]**, and an agent can call it every 5 minutes. Make the Plaid refresh opt-in. Default `refresh` to a plain sync.
5. **`agent_reader` login through the pooler is unproven.** The whole `query_sql` path depends on Supavisor accepting a custom role with a derived password. Test it on a real project first. The setup page should check it and say so when it fails. Also confirm the role cannot execute network-capable functions such as `dblink` or `pg_net`, since those would allow exfiltration.

**Medium**

6. **Net-worth history disagrees with the current figure.** `agent.net_worth_daily` includes hidden accounts. `listAccounts` totals exclude them. `overview` subtracts one from the other, so the 30-day change is wrong for anyone with a hidden account.
7. **Newly linked accounts look like gains.** An account contributes 0 before its first snapshot. Linking a brokerage shows as a jump in net worth. Report "accounts added in this period" in `overview`, or exclude them from change figures.
8. **Portfolio history dips.** `portfolio_value_daily` is not carried forward the way net worth is. A day with one account's snapshot missing shows a fall.
9. **Migrations run on preview builds** against the production database (section 1).
10. **`0001_schema.sql` fails on plain Postgres** (section 3).
11. **UTC dates** (section 3).
12. **Mixed currencies summed** (section 3).
13. **JWKS assumption.** Token checks use the project's JWKS. A project still on a shared HS256 secret has no usable keys, and every OAuth token fails with a bare 401 **[verify the default for new projects]**. Add it to the setup checks.
14. **Revocation is not immediate.** Tokens are verified locally. A revoked client keeps access until its token expires. Say so in `docs/security.md`.

**Low**

- `syncItem` releases the lease unconditionally in `finally`, including one another run took after expiry. Release only if the lease value is still yours.
- The webhook key cache never expires, and an unauthenticated caller can make the server call Plaid's key endpoint with arbitrary key ids.
- The update-mode branch of the exchange route passes `item_id` to SQL unchecked. A non-UUID gives a 500.
- The transaction upsert does not update `logo_url`.
- Items keep their old webhook URL if the domain changes.

---

## 6. Revised v0.1 scope

**Goal for v0.1:** a non-expert goes from the Deploy button to a correct answer from Claude about demo data in 10 minutes, and about their own accounts once they have provider keys.

**In**

- Deploy with one field, `OWNER_EMAILS`. Derived secrets. Optional `CRON_SECRET`.
- Public `/setup` page with self-running checks. Optional one-time Supabase token to apply the auth settings.
- Login by 6-digit code. Ownership bound to user id.
- Provider interface, with **Plaid** and **Demo** behind it. Provider keys entered in the app.
- Schema with internal ids, `connections`, `raw`, `is_transfer`, three category columns, and `settings` for timezone and base currency.
- Sync: transactions, balances, holdings. Re-run on skipped syncs. Disconnect that removes the item at the provider.
- MCP tools: `overview`, `list_accounts`, `search_transactions`, `spending_summary`, `get_net_worth`, `get_holdings`, `query_sql`, `refresh` as a plain sync.
- `agent.*` with comments and a generated schema description.
- Dashboard: overview, transactions, settings with connections and connected apps.
- Supabase OAuth, with `MCP_TOKEN` as the fallback.
- A real `docs/plaid.md` for the Production application.
- An upstream-update GitHub Action.

**Out, moved to v0.2**

- Saved queries and rules (extension tier 1). Manual accounts and CSV import. SimpleFIN.
- Spending and investments pages. Investment transactions. Recurring streams.

**Out, moved to v0.3 or later**

- Code extensions (tier 2), the outgoing-webhook extension, FX conversion, alerts, Teller and EU providers, a Docker image.

**Before anything else:** one end-to-end run against a real Supabase project and Plaid Sandbox. Every **[verify]** in this review should be closed in that run, and the `agent_reader` login through the pooler is the first thing to test.

### Decisions for the maintainer

1. **Derive the encryption key from a Supabase-provided secret?** It removes two deploy fields and the backup burden. Rotating that Supabase key then forces users to reconnect accounts. *I recommend yes.*
2. **Provider keys in the database, not in env?** It makes Sandbox to Production a form, and demo mode possible. Keys are then encrypted at rest, not held only in Vercel. *I recommend yes.*
3. **Paste a Supabase access token to automate auth settings?** It is convenient, but it asks a non-expert to handle an account-wide token. *I recommend offering it as optional, with verified manual steps as the default.*
4. **Is SimpleFIN a first-class path or a contribution?** It decides whether "no Plaid approval needed" is something the README can promise. *I recommend first-class, in v0.2.*
5. **Will agents ever write?** Recategorizing and saving queries from Claude are the most-requested kind of feature, and they end "read-only by construction". *I recommend not in v0.x. If later, annotations only, with a separate scope that is off by default.*
6. **Is the "no extension may move money" rule permanent?** It should be written down before the first extension is published.
7. **Demo mode: on by default or behind a button?** *I recommend a button on `/setup`, with a clear banner while demo data is present.*
8. **Email login for a second household member** needs custom SMTP under Supabase's default mailer limits. Accept that and document it, or add a password option for members.
