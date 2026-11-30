# Cloudflare port

**Decision (Nov 30):** move from Vercel + Supabase to Cloudflare-only (one account: Workers + D1 + Cron + OAuth provider).
The Vercel + Supabase deploy stays live (openbursar-app.vercel.app) until the Cloudflare version replaces it.
Owner login (Nov 30): **passkeys built into the app** (first-run claim with a one-time setup code; recovery via redeploy/secret rotation). Cloudflare Access = optional hardening. No Google/GitHub OAuth apps.
Provider default: **Plaid** (one provider for banks + investments); SimpleFIN / SnapTrade kept as optional no-approval providers.
Owner login (decided after the first spike pass): **passkeys built into the app**; Cloudflare Access is optional extra hardening.

Spike code: `cloudflare-spike/` on branch `work/cf-spike`. Deployed spike: https://openbursar-spike.zhaodongz2013062-5fc.workers.dev
(worker, D1 `openbursar-spike`, KV `openbursar-spike-oauth`; spike-only probe endpoints under `/api/spike/*` are gated by a Worker secret and must not ship).

Everything below is marked **measured** (I ran it, evidence given), **docs** (read in Cloudflare docs, not run), or **untested**.

## Verdict

**Viable on the Workers free plan, with three real constraints and no dealbreaker.**

1. The free plan documents **10 ms CPU per invocation**. Auth, MCP and an incremental sync fit (0 to 8 ms measured). A *cold* dashboard render did not (135 to 164 ms CPU measured on the first request in a fresh isolate), and a first full history import (44 ms) does not either. Cloudflare says an isolate gets "built-in flexibility" for occasional overruns and terminates a Worker that hits the limit consistently (docs). I saw requests of 1.3 s CPU succeed on this account and a 8e7-iteration loop (about 1.8 s) die (`exceededCpu`, error 1102), so the 10 ms limit is not a hard per-request kill, but nothing documented lets us rely on it. Plan for: free works for a single household in practice, Workers Paid ($5/mo) is the safe answer, and the product should say so plainly.
2. The existing app's bundle is **over** the free 3 MiB compressed limit today (3,270 KiB, measured), but only because of Supabase + postgres.js; the ported stack is 1.7 MB compressed in the spike and will land around 2.0 to 2.4 MB with the real pages (estimate).
3. `query_sql` has no database-level read-only mode on D1. Safety comes from a tokenizer validator (51 attacks rejected, tested on the real D1) and the residual risk is stated in Q3.

## 1. Dashboard on Workers (OpenNext)

**Works.** Evidence:
- The *real* app (copy of this repo, no source changes besides `build` = `next build`, `open-next.config.ts`, `wrangler.jsonc`) builds with `@opennextjs/cloudflare@1.20.19` + Next 16.4.6: all 20 routes, 7 s build. `wrangler deploy --dry-run`: **17,694 KiB / 3,270 KiB gzip**.
- Free plan limit is 3 MiB compressed (3,072 KiB), Paid 10 MiB. The real app is ~200 KiB over today; Supabase (`@supabase/ssr`, `supabase-js`), `postgres` and `jose` go away in the port.
- Spike worker (Next dashboard page reading D1 + MCP SDK + plaid + oauth provider + simplewebauthn): **9,176 KiB / 1,702 KiB gzip**, startup 41 to 53 ms. Increments: baseline OpenNext+MCP+OAuth 1,112 KiB gz, plaid/axios +324 KiB gz, passkeys +266 KiB gz.
- Deployed dashboard page reads D1 via `getCloudflareContext().env.DB`, and `cookies()` works (measured, deployed).
- `after()` (used in 7 places: `refresh`, connect, webhooks) works under OpenNext: deferred D1 write landed after the response (measured locally, `app/api/after-test`). Not yet re-tested on the deployed worker.
- `export const runtime = "nodejs"` and `export const maxDuration = 300` build and are ignored/harmless (measured). Edge runtime is not supported by OpenNext, so keep `nodejs`.
- `node:crypto` under `nodejs_compat`: HKDF (`hkdfSync`), AES-256-GCM (cipher/decipher + auth tag), `timingSafeEqual`, `createHash` all work deployed (`/api/spike/probe/crypto`). `lib/crypto.ts` can be reused unchanged except for the key source. `process.env` is populated from vars/secrets with this compatibility date.

What breaks / must change:
- **`proxy.ts` (Next 16 Node middleware)**: OpenNext prints "Node.js middleware support is experimental in cloudflare". It only refreshed the Supabase cookie, so it is deleted; the spike gates the dashboard at the Worker entry instead (session cookie check before `openNext.fetch`). Measured: dashboard redirects to /login without a session.
- `lib/auth.ts` (Supabase JWKS), `lib/db.ts` (postgres.js), `app/login`, `app/auth/callback`, `app/oauth/consent`, `app/api/oauth/protected-resource` are replaced (see Q2, Q4).
- `next.config.ts` rewrites for `.well-known` go away: the OAuth provider serves them in the Worker entry.
- The MCP route moves out of Next into the Worker entry (`src/mcp.ts`), because workers-oauth-provider wraps the whole Worker. This drops `after()`/`maxDuration` for MCP and keeps its CPU small.
- Static assets: **in this session only**, `wrangler deploy` with an `assets` binding failed with 401 on `/workers/assets/upload` (the session's network proxy overwrites the upload-session JWT in the Authorization header). Real users are unaffected. The spike is therefore deployed without an assets binding, so `/_next/static/*` 404s there; the spike page is server-rendered HTML with no client JS, so it is unaffected. **The full app's client JS must be verified on a normal machine.**
- Cloudflare's own docs now call **vinext** the recommended path for Next.js on Workers and keep OpenNext for existing apps. Not evaluated; worth a 1-day look before Phase 2 starts.

## 2. D1 port

Scheme: `fin.x` -> `fin_x` (tables), `agent.v` -> `agent_v` (views). All of `0001_schema.sql` + `0002_views.sql` is ported in `cloudflare-spike/migrations/0001_schema.sql` (+ `0002_passkeys.sql`), applied to the real D1 (measured, 25 statements OK). Views ported: accounts, transactions, balance_history, net_worth_daily, holdings, holding_history, investment_transactions, recurring (`portfolio_value_daily` ports as is, not included; `0004_rules_queries.sql` functions not ported).

| Postgres | D1 / SQLite | Note |
|---|---|---|
| schemas `fin`, `agent` | name prefixes | MCP docs/`SQL_SCHEMA` text must say `agent_*` and "SQLite dialect" |
| `uuid`, `gen_random_uuid()` | `text` default `lower(hex(randomblob(16)))` | ids become 32-hex strings |
| `timestamptz`, `now()` | `text` ISO-8601 UTC, `strftime('%Y-%m-%dT%H:%M:%fZ','now')` | `now() + interval '5 minutes'` leases need app-side timestamps |
| `date` | `text` `YYYY-MM-DD` | |
| `numeric` | `real` (float64) | **loses exactness**; fine for display, risky for sums of many cents. Alternative: integer cents + view-level `/100.0`. Decide before the port |
| `boolean` | `integer` 0/1 | MCP JSON shows 0/1 unless the view casts |
| `jsonb`, `->>`, `#>>` | `text` + `json_extract`, `json_each` | no GIN indexes; `raw` columns only |
| `bigserial` | `integer primary key autoincrement` | |
| `distinct on (bucket)` (net worth/portfolio series) | `row_number() over (partition by bucket order by date desc)` or `group by` + `max(date)` | window functions are supported |
| `date_trunc('month'/'week', d)` | `strftime('%Y-%m', d)`, `date(d,'weekday 0','-6 days')` | week start differs (Postgres Monday) |
| `generate_series` (spending pace grid) | recursive CTE or app-side | recursive CTEs are blocked in `query_sql` (Q3) but fine in app code |
| `filter (where ...)` | supported since SQLite 3.30 | |
| `ilike` | `like` (ASCII case-insensitive by default) | non-ASCII merchants will not fold |
| `extract(day from d)` | `cast(strftime('%d', d) as integer)` | |
| `::int`, `::uuid[]`, casts | `cast(x as integer)` | |
| `returning` | supported | |
| `on conflict ... do update` | supported, same syntax | |
| `count(*)::int` bigint handling | JS numbers already | the `readerTypes` shim disappears |
| SQL functions `fin.signed_balance/base_currency/local_today` | inlined into views (spike) or computed in app | SQLite has no user functions; `local_today` is an app concern |
| `fin.apply_rules`, `fin.rule_matches` (0004) | rewrite in TypeScript, run in the sync batch | the set-based plpgsql rule engine does not port; budget real time |
| RLS, `agent_reader` role, `search_path` | nothing | replaced by the validator (Q3) |
| `begin/savepoint` transactions | `db.batch([...])` is one atomic transaction | no interactive transactions |

D1 limits that shaped the code (measured on the real D1 unless noted):
- **Max 100 bound parameters per statement** (docs; local workerd did not enforce). The spike inserts thousands of rows per statement by binding **one JSON array and expanding with `json_each()`**. First demo import: 740 transactions + 2,005 balance snapshots + 2,807 holding rows + accounts/securities/recurring = **13 statements in one `db.batch`**, 12,204 rows written (indexes count), 112k rows read. Incremental day: 9 statements, 87 rows written.
- `prepare()` with `a; b` **runs every statement** (measured, an INSERT after a SELECT wrote a row), which is why the validator bans `;`.
- No cross-database queries or ATTACH (authorizer refuses it: `SQLITE_AUTH`).
- Demo provider reused unchanged (`lib/providers/demo.ts`); `applyBatch` is re-implemented in `cloudflare-spike/src/apply.ts` (about 150 lines for accounts, snapshots, transactions, securities, holdings, investment tx, recurring, cursor). The dashboard (net worth, spending top categories, accounts) and MCP `overview` read the ported views on the deployed worker.

## 3. `query_sql` sandbox on D1

**What D1 itself allows** (measured on the deployed D1, no validator):
- `PRAGMA query_only`, `PRAGMA writable_schema`, `ATTACH`: refused with `SQLITE_AUTH` (D1 has an authorizer, but it only blocks those). So the "wrap in query_only" idea does **not** work.
- Writes, `WITH ... INSERT/DELETE`, multi-statement `select 1; insert ...`: all succeed. `sqlite_master` and `pragma_table_info()` are readable. `load_extension` refused.
- Cost: a recursive CTE counting to 30,000,000 ran 4.9 s and billed **30,000,001 rows read** (free plan: 5M rows read/day). An agent-written query can exhaust the daily read quota.
- Sessions API / read replication give no read-only guarantee (docs); there are no roles.

**Options**

| Option | Verdict |
|---|---|
| Strict validator in front of the same D1 | **Recommended for v1.** Cheap, no data duplication, tested |
| Second D1 holding only materialized `agent_*` tables | Strongest (a bypass can read only what the agent can already read and can only damage a derived copy). Costs a second write per sync and copying rows through the Worker (CPU, more subrequests). Keep as the hardening upgrade |
| Durable Object with SQLite copy | Same shape as the second D1, more moving parts |
| `sql.js`/wasm in-memory copy per request | Perfect isolation, but loading the data each call costs CPU the free plan does not have |

**Implemented** (`cloudflare-spike/src/sandbox.ts`): a hand-written tokenizer (no parser dependency) that
rejects `;` anywhere outside a string, all comments, bind parameters, unbalanced parentheses; requires the first verb to be SELECT/VALUES, and for `WITH` walks the CTE list to find the real verb (so `WITH x AS (...) DELETE ...` is rejected); bans DML/DDL/PRAGMA/ATTACH/VACUUM/`EXPLAIN`/`RECURSIVE`/`INTO`/`RETURNING`/`MATCH`/`randomblob`/`zeroblob` at any depth; bans every identifier (bare or `"quoted"`, `[bracketed]`, `` `ticked` ``) starting with `fin_`, `sqlite`, `_cf_`, `d1_`, `pragma_`, `main`, `temp`. The query runs wrapped in `select * from (...) limit 501`.
- `cloudflare-spike/scripts/sandbox-tests.ts`: **51 attacks rejected, 11 legitimate queries accepted, 0 failures** (writes, CTE writes in 4 forms, ATTACH, pragma + pragma table functions, sqlite_master in 4 quoting forms, internal tables incl. via join/subquery, comments, multi-statement, memory bombs, recursive CTE, load_extension, bind params, paren escape, NUL byte, unicode semicolon).
- Through the real deployed MCP endpoint with an OAuth token: 7 attack queries rejected, a legitimate one returned rows (oauth-flow step 12).
- Why it is sound: in SQLite a single statement that begins with SELECT cannot modify the database (no data-modifying CTE in a SELECT, no side-effecting core functions, `load_extension` disabled). The validator only has to guarantee "one statement, starting with SELECT, no internal object names", and it fails closed on anything it does not tokenize.

**Residual risk (honest):** (1) a lexer differential between my tokenizer and SQLite's could let a second statement through; mitigated by rejecting `;` and comments entirely and by the SELECT-only grammar fact above, but it is the single barrier, there is no DB-level backstop; impact would be data loss or modification of the finance tables (D1 Time Travel gives point-in-time restore: docs, untested). (2) Reading `fin_connections.secret_enc` (AES-GCM ciphertext; key is a Worker secret, not in D1) if the prefix check were bypassed. (3) Availability/cost: cross joins and large scans still burn rows-read; only `recursive` is blocked. D1 aborts a query after about 30 s. Add a cheap guard later (e.g. refuse more than N joins). (4) A convention the CI must enforce: every table/view except `agent_*` must start with `fin_`/`sqlite_`/`_cf_`/`d1_` (a future migration breaking this silently opens a hole). Add a test that reads `sqlite_master`.

## 4. Auth

### 4a. MCP OAuth with workers-oauth-provider 1.4.0 (**works, deployed**)

`@cloudflare/workers-oauth-provider` wraps the Worker: `/api/mcp` is the protected API route, `/authorize` is our page, everything else goes to the default handler (our auth pages + OpenNext).
`cloudflare-spike/scripts/oauth-flow.mjs` runs the flow the way claude.ai does and passed against the **deployed URL** (all steps measured):
1. unauthenticated `POST /api/mcp` -> `401` + `WWW-Authenticate: Bearer realm="OAuth", resource_metadata=".../.well-known/oauth-protected-resource/api/mcp", scope="mcp:read"`
2. RFC 9728 protected-resource metadata (path form; I also serve the root form), RFC 8414 authorization-server metadata (`S256` only, `registration_endpoint`, `iss` response parameter supported, `client_id_metadata_document_supported: false`)
3. RFC 7591 dynamic client registration (`token_endpoint_auth_method: none`, `redirect_uris` for `https://claude.ai/api/mcp/auth_callback`) -> `201`
4. `/authorize` with PKCE S256 + `resource` (RFC 8707) -> consent page (CSRF-bound handle cookie) -> approve -> `302` to the client with `code`, `state`, `iss`
5. `/token` authorization_code + code_verifier + resource -> access + refresh token; wrong verifier -> `400 invalid_grant`; replayed code revokes the grant
6. MCP `initialize`, `tools/list`, `tools/call overview`, `tools/call query_sql` with the token -> `200`; garbage token -> `401`; refresh_token grant -> `200`
This matches what claude.ai custom connectors expect (401 challenge -> protected resource metadata -> AS metadata -> DCR -> PKCE). **Not tested with the real claude.ai connector UI**, only a client that follows the same steps; do that early in Phase 2 (including the connector's `redirect_uri` set and its handling of the `resource` parameter).

Things to know:
- **It needs a KV namespace (`OAUTH_KV`)** for clients, grants, tokens. KV Edit permission is therefore required on the deploy token. Deploy-button provisioning covers KV.
- The canonical resource/issuer URL is fixed per `OAuthProvider` instance, and a one-click deploy does not know its own `*.workers.dev` hostname at build time. The spike builds the provider **lazily per request origin** (cached in the isolate). Works; the connector URL is `https://<worker>.<subdomain>.workers.dev/api/mcp`.
- Access tokens last 1 h, refresh tokens 30 days (defaults). A grant is bound to the owner id: after `reset-owner` every old MCP token returns 401 (measured).
- Provider CPU: token/refresh calls are a few ms (tail data); not separately profiled.

### 4b. Owner login: **passkeys in the app** (default), Access as optional hardening

**Implemented and tested** (`src/auth.ts`, `migrations/0002_passkeys.sql`, `scripts/passkey-flow.mjs`): `@simplewebauthn/server` 14.1 runs on workerd (ES256 verification costs 1 to 5 ms CPU measured on the deployed worker; bundle +266 KiB gz).
Test method: a **software authenticator** (ES256 key, "none" attestation, hand-built CBOR/authData/DER signatures) drives the real endpoints, locally and on the deployed worker. **No real browser/OS authenticator was used**; the browser JS (`navigator.credentials.create/get`, about 15 lines) is written but unexercised, test it on real devices (Chrome, Safari, a password manager, a phone) before relying on it.

Design:
- **First-run claim**: no owner row -> `/login` shows "Claim this OpenBursar". The claim needs the one-time **setup code** (`SETUP_CODE` Worker secret, at least 8 chars, compared in constant time), limited to 5 wrong tries per 15 min (D1 counter). The claim is atomic (`insert ... where not exists`), so two racing claims cannot both win. Once an owner exists the setup code is dead (measured). Without the code nobody can claim, so there is no "first visitor wins" race.
- **How the owner gets the setup code**: they choose it. The deploy form shows a field `SETUP_CODE` with the description "Type any 12+ character phrase. You will enter it once to create your passkey." Nothing is generated or printed anywhere (printing in build logs or a dashboard is more steps and leaks). If they forget it they can change the secret in Settings > Variables and Secrets.
- **Credential storage**: D1 `fin_passkeys` (credential id, COSE public key, signature counter, transports, label). Public keys only, nothing secret.
- **Session**: `__Host-ob_session`, HttpOnly, Secure, SameSite=Lax, 7 days, value = `base64url(json{sub,exp}).HMAC-SHA256`; key = HKDF of the master secret. A session is valid only while `sub` equals the owner row, so `reset-owner` kills all sessions at once. Challenges live in a 5-minute signed cookie (no server state). All state-changing auth POSTs require `Origin` = own origin (measured: cross-origin POST -> 403).
- **Additional passkeys**: `/auth/passkeys` (session required) lists and adds passkeys; existing credentials are sent as `excludeCredentials` (measured). Adding a passkey without a session -> 401.
- **Counter / replay**: assertion with a regressing counter refused; assertion for another origin refused (measured).
- **Recovery ("if you can redeploy, you're the owner")**: set or change the `RESET_OWNER` Worker secret to any new value (dashboard: Settings > Variables and Secrets, or `wrangler secret put RESET_OWNER`). On the next request the Worker sees an unseen hash, deletes the owner and all passkeys, and `/login` offers the claim form again (needs `SETUP_CODE`). Measured both locally and on the deployed worker (~8 s secret propagation). It also invalidates every session and every MCP OAuth grant (bound to the old owner id). Anyone who can edit Worker secrets already controls the deployment, so this adds no new trust.
- **`/authorize` requires the passkey session**: without it, redirect to `/login?next=...`, then back (measured). The consent page shows client name and redirect host and uses the library's CSRF-bound handle.
- **Dashboard** is gated the same way at the Worker entry.
- **rpID**: the request hostname (`<worker>.<subdomain>.workers.dev`), origin = `https://` + hostname. **Passkeys are bound to the rpID.** Consequences: adding a custom domain later means the existing passkeys do **not** work on the new hostname, and changing the workers.dev subdomain/worker name breaks them too. Options: keep logging in on the original hostname (any hostname reaching the Worker works for the API/MCP), or register a new passkey on the new hostname (needs the setup code or a `RESET_OWNER` reset), or use WebAuthn Related Origin Requests (`/.well-known/webauthn` on the rpID host listing the other origins; supported in recent Chrome and Safari, not everywhere). The OAuth issuer is also the origin, so a new domain means re-adding the MCP connector. Document "pick your domain first" in the setup guide. Resetting the rpID cleanly means `reset-owner`.
- Lost-all-devices without redeploy access = locked out by design; synced passkeys (iCloud/Google/1Password) make this rare.

**Cloudflare Access (optional extra, brief)**:
- One click on a Worker (Settings > Domains & Routes > "Enable Cloudflare Access" for workers.dev, or Workers & Pages > Worker > Access tab since Aug 2026) creates an Access app and lets you allow "Cloudflare account members" / emails / domains (docs).
- **Zero Trust onboarding asks for payment details even on the free plan** ("this step is still needed but you will not be charged": docs). That alone disqualifies it as the default. Built-in login is one-time PIN by email; Google/GitHub/Entra etc. are added in Zero Trust > Integrations (I am not documenting a Google setup).
- API automation: `POST /accounts/{id}/access/apps` with a `worker` destination and policies, token permission **Access: Apps and Policies Write** (plus **Access: Organizations, Identity Providers, and Groups Write** to create the org/IdP). The current token has neither; my API probe of `access/organizations` returned an authentication error. I did **not** try to enable it.
- Fitting it with OAuth: Access in front of the whole Worker would block claude.ai's anonymous calls to `/api/mcp`, `/token`, `/register`, `/.well-known/*`, `/api/webhooks/*`. You must add separate Access apps with `bypass` policies on exactly those paths (docs: "Bypass a public endpoint", per-path apps), leaving `/authorize` and the dashboard protected. WebSocket upgrades fail on worker-level Access (irrelevant to us).
- JWT verification in the Worker: header `Cf-Access-Jwt-Assertion`, verify RS256 with `jose` against `https://<team>.cloudflareaccess.com/cdn-cgi/access/certs`, check `iss` = `https://<team>.cloudflareaccess.com` and `aud` = the app's AUD tag (env vars `TEAM_DOMAIN`, `POLICY_AUD`); or just use `ctx.access` (docs). Untested here.
- Verdict: leave as a documented optional layer ("also require Cloudflare sign-in"), not a dependency.

GitHub OAuth and email OTP (Cloudflare Email Service) were **not built or measured**. For the record: GitHub OAuth needs a GitHub OAuth App (about 8 clicks, client id/secret as secrets, no payment) and ties the owner to a GitHub account; email OTP needs sending-domain setup and was not researched. Passkeys need no third party and no payment.

## 5. Runtime fit

**Plaid SDK (`plaid/legacy`, axios): works on workerd with `nodejs_compat`, no changes** (measured).
- Deployed worker: `institutionsGet` with fake credentials reached Plaid and returned a structured 400 `INVALID_FIELD` through axios (so the HTTP adapter works).
- Real Plaid Sandbox (client id given, secret injected by the dev proxy): the same SDK inside `wrangler dev` (workerd) ran `sandboxPublicTokenCreate` (transactions + investments) -> `itemPublicTokenExchange` -> `accountsGet` (14 accounts) -> `transactionsSync` (48 added, 62 KB JSON, `has_more: false`) -> `investmentsHoldingsGet` (13 holdings, 13 securities) -> `investmentsTransactionsGet` (100) -> `transactionsRecurringGet` -> `itemRemove`. Network latency (my sandbox, not CPU): token create 9.6 s (sandbox oddity), others 0.26 to 1.3 s.
- Caveat: workerd's own outbound fetch bypasses this container's proxy, so the secret was never present in the Worker; a tiny local Node relay (`scripts/plaid-relay.mjs`) forwarded calls through the proxy. The SDK/axios/workerd code path is real. A deployed Worker cannot be tested against the sandbox with the injected secret.
- Cost: the SDK adds +324 KiB gz and 2.4 MB raw to the bundle. Smallest fix is none. If the bundle gets tight, raw `fetch` for the ~8 endpoints we use drops almost all of it (about a day).
- **Not measured: CPU of a real Plaid sync on Cloudflare** (no secret on the deployed Worker). TLS and network wait do not count as CPU; JSON parse of a 62 KB page and our mapping do. Estimate a few ms per page; to be measured with a real key in Phase 2.

**Cron Trigger alongside OpenNext: works, deployed** (measured). The custom entry `src/worker.ts` exports `fetch` (OAuthProvider -> default handler -> OpenNext) and `scheduled` (runs the demo sync). A `* * * * *` trigger fired (D1 `last_synced_at` moved at 10:49:43 UTC) about 5 min after the deploy that created it; `wrangler tail` showed no scheduled events (use D1 state). Restored to `17 7 * * *`. Cron needs no extra scopes. The OpenNext worker's other exports (`export * from ".open-next/worker.js"`) must be re-exported from the custom entry.

**Free-plan sync feasibility** (measured with `wrangler tail` cpuTime, deployed, free plan):

| Operation | CPU | Wall |
|---|---|---|
| first demo import (740 tx, 2,005 + 2,807 snapshot rows, 13 statements) | **44 ms** | 465 ms |
| incremental sync (5 tx, 9 statements) | **6 to 8 ms** | 85 ms |
| passkey verify / login options / session check | 0 to 5 ms | 1 to 50 ms |
| `GET /login`, `GET /` after sign-in (warm-ish) | 4 to 6 ms | 25 ms |
| dashboard SSR, first request in a fresh isolate | **135 to 164 ms** | 151 to 175 ms |

- Subrequest limits (measured): external `fetch()` stops at **50** ("Too many subrequests"), as documented for Free. **D1 queries did not hit the 50 cap** (120 sequential D1 queries in one invocation OK); docs: 1,000 internal subrequests on Free, 10,000 on Paid.
- Per Plaid item a sync is roughly 5 to 7 external calls (accounts, `transactions/sync` pages, holdings, investment transactions, recurring). So one invocation can handle about 7 items before the 50 cap; fan out one invocation per connection. Without Queues: the cron handler calls its own Worker (service binding or `fetch`) once per connection, each its own invocation with fresh limits (untested). Queues are available to this token (the API listing works) but I did not verify free-plan terms; Durable Objects are not needed.
- CPU: **a daily incremental sync per item fits 10 ms only if provider JSON handling stays small**; a first-time history import (Plaid returns up to 24 months, many pages) will not fit 10 ms (a 44 ms import of data we generated ourselves). Mitigations on free: page it over many invocations (cursor already persisted), or accept the isolate tolerance. Honest answer: **plan for Workers Paid for reliability**; it also lifts the bundle limit to 10 MiB, CPU to 30 s, subrequests to 10,000. "Free" is a best effort for a household with one or two items.
- Observed enforcement on this free account: 6e7-iteration busy loop (1.3 s CPU) succeeded, 8e7+ failed with `exceededCpu` / error 1102. Not a documented guarantee.

## 6. Secrets

No `SUPABASE_SECRET_KEY` exists, so the master secret for `lib/crypto.ts` (HKDF -> AES-GCM provider tokens, session HMAC key) has to come from a Worker secret.
- **Recommended**: Deploy button prompts for it (`.dev.vars.example` lists `TOKEN_ENC_KEY` and `SETUP_CODE`; `package.json` `cloudflare.bindings.<NAME>.description` gives the help text, docs). Text: "Type or paste a long random phrase (20+ characters). Store it in your password manager: if you lose it you must reconnect your banks." Two fields at deploy time (`SETUP_CODE`, `TOKEN_ENC_KEY`), or **one** if we derive the setup code from a single `OPENBURSAR_SECRET` (type it again at claim time). One field is fewer clicks; two fields keep the credential you type into a web form separate from the encryption key. I implemented two; the choice is a Phase 2 product decision. The Worker should refuse to start encryption when the key is shorter than 16 chars.
- **Alternative: generate on first run and store in KV.** Zero input, but KV is readable by anything with the Worker's bindings and by the account; a D1 export (which users take as a backup) would not contain it, so a leaked backup stays useless. Weaker than a Worker secret (the account/token compromise gets key and data together) but arguably fine for the threat model "leaked D1 dump". Reasonable as the fallback when the field is left empty (show a warning).
- **Not recommended: store the key in D1** (a database export would carry key and ciphertext together).
- Rotation: changing `TOKEN_ENC_KEY` invalidates sessions and makes stored provider tokens undecryptable (reconnect), same as today. Do not put secrets in `vars`.

## 7. Deploy UX ("Deploy to Cloudflare" button) (docs; not run)

- Button URL: `https://deploy.workers.cloudflare.com/?url=<github repo URL>` (README badge). It: (1) forks/copies the repo into the user's GitHub or GitLab, (2) **auto-provisions KV, D1, R2 bindings declared without IDs in `wrangler.jsonc`** and binds them (wrangler 4.45+ "automatic provisioning" does the same on `wrangler deploy`), (3) sets up Workers Builds CI/CD on push, (4) preview URLs per branch.
- **Migrations are not automatic**: put them in the repo `package.json` `deploy` script, e.g. `"deploy": "opennextjs-cloudflare build && wrangler d1 migrations apply DB --remote && opennextjs-cloudflare deploy"`, referencing the **binding name**, not the database name (docs). The button pre-fills Build/Deploy commands from `package.json`.
- **Secrets**: `.dev.vars.example` / `.env.example` entries are prompted in the dashboard form; `package.json` `cloudflare.bindings` adds descriptions. Plain variables come from `vars`.
- Workers Builds needs build variables for `NEXT_PUBLIC_*` (docs, OpenNext page).
- `wrangler.jsonc` must live at the repo root, or the button points at a subfolder (`.../tree/main/<dir>`); since the Next app is the root app, Phase 2 puts the Cloudflare config at the root and retires the Vercel setup (or keeps the Vercel app in `vercel/`).
- What the user clicks: see the setup draft below. I could not run the button end to end (it needs a GitHub repo and the user's browser); the spike used `wrangler d1 create` / `kv namespace create` / `wrangler deploy` directly. **Verify the button on a throwaway fork before promising the flow**, specifically: IDs for D1/KV really are provisioned from bare bindings, the `deploy` script migration step works with OpenNext, and the secrets form appears.

## Recommended architecture

```
Browser / claude.ai
        |
   Cloudflare Worker (single, src/worker.ts)
   |- OAuthProvider (workers-oauth-provider): /.well-known/*, /register, /token, bearer check for /api/mcp
   |    '- /api/mcp -> MCP server (stateless, in-Worker) -> D1 (agent_* views, validated query_sql)
   |- defaultHandler: /login, /auth/* (passkeys), /authorize (needs passkey session), webhooks
   |    '- everything else -> OpenNext (Next 16 dashboard), gated by passkey session
   '- scheduled(): cron -> per-connection sync -> providers (plaid / simplefin / snaptrade / csv / demo) -> D1 batch
D1: fin_* tables, agent_* views, fin_passkeys.   KV: OAuth state only.   Secrets: TOKEN_ENC_KEY, SETUP_CODE, RESET_OWNER (recovery)
```
Paid plan strongly recommended; the code paths are written to fit free where possible (one connection per invocation, one `db.batch` per sync, JSON-expanded inserts).

## Porting plan (Phase 2) with estimates (one engineer, days)

1. **Worker shell + build** (OpenNext, custom entry, wrangler config at root, deploy button, `deploy` script with migrations): 2 d. Verify client JS assets on a normal machine, evaluate vinext (+1 d).
2. **D1 data layer**: replace `lib/db.ts`/`queries.ts`/`saved-queries.ts`/`settings.ts` call sites with D1 (`prepare/bind/batch`), type adapters (0/1 booleans, text dates), rewrite the 411-line `queries.ts` for SQLite dialect (distinct on, date_trunc, generate_series): 5 d.
3. **Sync core** (`applyBatch` for all provider outputs, leases without interval math, rule engine `apply_rules` in TS, sync_runs, per-connection fan-out from cron, webhook-triggered sync via `ctx.waitUntil`/Queue): 4 d.
4. **Providers**: plaid works as is; SimpleFIN/SnapTrade/CSV need only fetch checks and `node:crypto` replacement: 2 d. Real Plaid CPU/size measurement included.
5. **Auth**: productionize passkeys (page UI in Next, passkey management, session middleware, reset-owner doc, Related Origins option), remove Supabase auth/consent/protected-resource routes, `OWNER_EMAILS` gone: 3 d, plus real-device testing 1 d.
6. **MCP**: move to the Worker entry, port tools to D1, update `SQL_SCHEMA` text, validator hardening + CI schema-prefix test, test with the real claude.ai connector: 3 d.
7. **Secrets/crypto**: key from `TOKEN_ENC_KEY`, remove HKDF-from-Supabase assumption, migration note for existing deployments: 1 d.
8. **Data migration** from existing Supabase deployments (export script, CSV/JSON import into D1): 2 d (optional; most users are new).
9. **Tests/CI**: port `test:unit`, replace `test:db` (Postgres) with Miniflare/D1; run `tsc` for both targets: 3 d.
10. **Docs, setup guide, security doc update**: 2 d.

Total about 27 working days; the tall poles are queries.ts (5), sync core (4), and real-device/real-connector verification.

## User setup draft (what a self-hoster clicks)

1. Click **Deploy to Cloudflare** in the README. Sign in or create a free Cloudflare account (no payment method needed for the Workers free plan).
2. Authorize GitHub (the button copies the repo to your account). Keep the prefilled names.
3. Fill the two secret fields: **Setup code** (any 12+ character phrase; remember it for step 5) and **Encryption key** (long random phrase; save it in your password manager).
4. Click **Deploy**. Wait about 2 minutes. Open the `*.workers.dev` link shown at the end. (First time only: if Cloudflare asks you to pick a workers.dev subdomain, pick one. Choose it before step 5: passkeys are tied to this address.)
5. On the page, enter your setup code and tap **Create passkey** (Face ID / Touch ID / Windows Hello / password manager). You are now the owner.
6. Optional: **Connect a bank** (Plaid keys) or **Try the demo data**.
7. In Claude: Settings > Connectors > Add custom connector > paste `https://<your-address>/api/mcp`. A passkey prompt appears; tap Allow.
Recovery: Cloudflare dashboard > your Worker > Settings > Variables and Secrets > change `RESET_OWNER` to any new value > reload the page > claim again with your setup code.
Optional hardening: add Cloudflare Access (needs a Zero Trust org; Cloudflare asks for a payment method even on its free plan).

## Open risks and unknowns

- **Free-plan CPU (10 ms)**: cold dashboard SSR (135 to 164 ms) and first-time history imports exceed it; enforcement is lenient but not guaranteed. Needs Paid for any promise. Measure warm SSR over many requests and a real Plaid import.
- **Passkey browser path untested** with real authenticators; rpID lock-in on hostname changes; no recovery without redeploy access (by design).
- **query_sql**: single-barrier validator, no DB-level backstop; second-D1 upgrade path exists. Needs a CI check for table prefixes, a fuzz run against the SQLite lexer, and Time Travel verified.
- **claude.ai connector** compatibility verified only against a standards-following client, not the real UI.
- **Deploy button** flow not run end to end; D1 migration inside the `deploy` script and OpenNext static assets on a normal machine unverified (this session's proxy broke asset upload).
- **numeric -> real**: decide integer cents vs float before porting queries.
- **Access** not built, not enabled; needs token scope **Access: Apps and Policies Write** and **Access: Organizations, Identity Providers, and Groups Write** if we ever automate it.
- **Cron**: first fire took about 5 minutes after the schedule was created; daily jobs are fine, "sync now" must not rely on cron.
- **OpenNext vs vinext**: Cloudflare now recommends vinext for new Next apps; OpenNext remains supported.
- Spike leftovers: deployed worker has probe endpoints, a demo-data owner that was reset, and an every-day cron; delete `openbursar-spike`, D1 `openbursar-spike` and KV `openbursar-spike-oauth` when done.

## Decisions after the spike (Nov 30)
- Real-device passkey test: **passed** (Don's phone, deployed spike).
- Money stored as **integer cents**.
- **One deploy-time secret** (passphrase = setup code; encryption key derived via HKDF).
- Workers Paid recommended; code must still run on free where possible.
- Port happens on branch `cloudflare`; Vercel version stays on `main`/`release` until cut-over.

## Phase 1 status

- [x] Next.js 16 dashboard on Workers (OpenNext), real app built and sized
- [x] D1 schema + views, demo data import, MCP overview/query_sql on D1
- [x] read-only sandbox for `query_sql`: validator + escape tests
- [x] MCP OAuth (workers-oauth-provider) on the deployed worker
- [x] passkey owner login with setup-code claim and reset-owner recovery
- [x] Plaid SDK on workerd, cron coexisting with OpenNext, CPU/subrequest measurements
- [ ] Deploy button run on a fork, real-device passkey test, real claude.ai connector test

## Port contract (foundation / data layer / sync core, branch `work/cf-foundation`)

Written early so the auth + MCP port can code against it. Source of truth is the code; this is the summary.

**Env and bindings** (`lib/db.ts`)
- `type Env = { DB: D1Database; OAUTH_KV: KVNamespace; OWNER_PASSPHRASE: string; RESET_OWNER?: string; ASSETS?; SELF?; BASE_URL?; PLAID_*? }`.
- `getEnv()` returns the Env everywhere: Next handlers (OpenNext context), `next dev`, tests. In the Worker entry call **`bindEnv(env)` first thing in `fetch()` and `scheduled()`** (it is a module-level cache; bindings are constant per isolate). `tryGetEnv()` returns undefined instead of throwing. `db()` = `getEnv().DB`.
- D1 helpers (all in `lib/db.ts`): ``sql`...` `` tagged template (fragments nest; values are always bound), `all/first/exec/batch`, `inList(xs)` (one bound JSON param, use instead of `in (?,?,...)`: D1 allows 100 params per statement), `json()`, `readonlyQuery(sql, maxRows, params)` (validator in `lib/sql-sandbox.ts`).
- Secrets: **one**, `OWNER_PASSPHRASE` (12+ chars, 20+ recommended). `lib/crypto.ts`: `deriveKey("encryption"|"setup-code"|"session"|"cron")` (HKDF-SHA256, salt `openbursar`), `setupCodeMatches(candidate)` (constant time, for the claim form), `encrypt/decrypt`, `safeEqual`, `randomToken`, `sha256hex`. Use `deriveKey("session")` for the cookie HMAC. Env vars: `envVar(name)` in `lib/env.ts`.

**Schema** (`migrations/`, wrangler D1 migrations; apply with `wrangler d1 migrations apply DB`)
- Auth tables the other agent owns: `fin_owner(user_id pk, created_at)` (single row; replaces the spike's `fin_members`, no email), `fin_passkeys(credential_id pk, user_id -> fin_owner, public_key, counter, transports, device_type, backed_up, label, created_at, last_used_at)`, and `fin_settings(key, value json text, secret_enc, updated_at)` (use `getSetting/setSetting` from `lib/settings.ts`; the spike's `reset_applied` / `setup_fail` keys live here).
- Money columns are integer cents (`*_cents`); `agent_*` views expose decimal dollars; booleans 0/1; dates `YYYY-MM-DD` text; ids uuid-v4 text.

**Sync** (`lib/sync.ts`)
- `syncAll(reason, { connectionId? })`, `syncConnection(id, reason)`, `createConnection(providerId, connected)`, `disconnectConnection(id, opts)`, `recentRefresh()` (5-minute cooldown lookup used by the MCP `refresh` tool).
- `runScheduledSync(env, ctx)`: call from `scheduled()`. Fans out one connection per invocation (self-fetch `POST /api/cron/connection?id=` with `Authorization: Bearer <deriveKey("cron") hex>`; falls back to inline when the origin is unknown). **The Worker entry's session gate must let `/api/cron/*` and `/api/webhooks/*` through** (both authenticate themselves).
- Background work uses `runInBackground(promise)` (`lib/background.ts`): `ctx.waitUntil` under Workers.
- Do not edit `lib/queries.ts` signatures; MCP tool bodies call them. `lib/mcp.ts` only needed a 5-line patch for the `refresh` cooldown and imports (see commit log).

## Deploy (Workers Builds)

Production deploys from Cloudflare Workers Builds (GitHub), not from a dev container.
- Worker `openbursar`; D1 `openbursar` (binding `DB`, `migrations_dir: migrations`); KV `openbursar-oauth` (binding `OAUTH_KV`). Required secret: `OWNER_PASSPHRASE`.
- Build command: `npm run build` (= `opennextjs-cloudflare build`, produces `.open-next/`).
- Deploy command: `npm run deploy` (= `wrangler d1 migrations apply DB --remote && wrangler deploy`). `npm run deploy:local-build` builds first, for a normal machine.
- `wrangler.jsonc` declares `DB` and `OAUTH_KV` without ids. Wrangler 4.45+ auto-provisions bindings during `wrangler deploy`, but `d1 migrations apply` runs BEFORE the deploy, so on the very first build the database may not exist yet. Unverified. Safe path: pre-create D1 `openbursar` and KV `openbursar-oauth` once (API or dashboard); if migrations still cannot resolve the DB, add its `database_id` to `wrangler.jsonc`.

### Port contract: additions (end of foundation work)
- **Owner check placeholder:** pages, server actions and owner-only API routes import `getOwner()` from `lib/owner.ts` (null = signed out; `ownerExists()` = has fin_owner a row). The placeholder only passes with `DEV_AUTH_BYPASS=1`. The auth port should re-implement it (same signature) rather than touch every call site. `signOut` in `app/actions.ts` just deletes cookie `__Host-ob_session` (rename to match).
- **Legacy files left for the auth/MCP port to delete or replace** (they still import Supabase/jose and do not compile): `lib/auth.ts`, `app/login/*`, `app/oauth/consent/*`, `app/api/oauth/protected-resource/route.ts`, `app/api/mcp/route.ts`. `lib/mcp.ts` compiles (imports `recentRefresh`); its `SQL_SCHEMA` text still says Postgres `agent.*` and must say SQLite `agent_*`. `tests/mcp/` was removed (Postgres harness); re-create it on `tests/helpers/db.ts` (`startDb()`, `T`/`W` SQL shorthands).
- `src/worker.ts` is a placeholder (forwards to OpenNext, exports `scheduled`); replace it.
- `PLAID_BASE_URL` (optional env) overrides the Plaid host (local proxy/relay for sandbox testing from containers whose workerd bypasses the HTTPS proxy).
- `OWNER_PASSPHRASE` minimum length 12 (`MIN_PASSPHRASE_LENGTH`).

## Foundation progress (branch `work/cf-foundation`)
- [x] wrangler.jsonc (DB, OAUTH_KV, daily cron, nodejs_compat), open-next.config.ts, next.config.ts, scripts; Supabase/postgres/jose, `proxy.ts`, `vercel.json`, `scripts/migrate.mjs` removed
- [x] D1 migrations 0001 schema (cents, fin_owner, fin_passkeys, rules, saved queries), 0002 agent_* views (dollars), 0003 seeded saved queries
- [x] `lib/db.ts` D1 accessor + SQL builder (works in Next, `next dev`, Worker entry, tests)
- [x] `lib/queries.ts`, `lib/saved-queries.ts`, `lib/settings.ts`, `lib/rules.ts` on SQLite
- [x] `lib/sql-sandbox.ts` validator (+ `$N` parameters, AGENT_VIEWS allow-list, join cap) with CI schema-convention test
- [x] `lib/sync.ts`: D1 batch apply (cursor in the same batch), epoch-ms leases, rules in SQL, sync_runs, `runScheduledSync` fan-out, background via waitUntil
- [x] `lib/crypto.ts`: one secret, HKDF infos `encryption | setup-code | session | cron`
- [x] dashboard pages/actions/routes/setup checklist adapted; no auth UI built
- [x] tests on local D1 (Miniflare via wrangler `getPlatformProxy`) + CI workflow
- [ ] Not done: README/docs/setup.md/security.md still describe Vercel + Supabase; `docs/` rewrite; data migration script from Supabase; real-browser check of client JS (assets upload is broken in this session's proxy); vinext evaluation

## Decisions made in the port
- **Rules failure vs atomicity:** the rules statement runs right after the atomic batch, not inside it, so a rule problem can never fail a sync (the Postgres version used a savepoint for the same reason). The cursor and data are atomic.
- **Transaction `raw` is not stored** (spike behavior; saves rows written and CPU; nothing reads it). Account `raw` is stored.
- **Fan-out transport:** `SELF` service binding if configured, else self-fetch of BASE_URL / remembered origin, else inline. Remembered origin is written by the dashboard layout (`fin_settings.base_url`).
- **Queries read the agent_* views** (dollars as REAL) and round to 2 decimals, as before; sums of cents-derived floats can differ from exact integer sums only below the rounding digit.
- **Leases:** conservative follow-up rule: any request that arrives after the lease was taken triggers one more pass.
- **Test engine:** wrangler `getPlatformProxy` (workerd + real D1 binding). Wrapped to throw above 100 bound params, which local D1 does not enforce.
- `build` script = `opennextjs-cloudflare build` with `buildCommand: "next build"` in open-next.config.ts (otherwise OpenNext re-invokes `npm run build` forever).
