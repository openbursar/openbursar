# Review of docs/extensibility.md

Reviewed against branch `cloudflare` at 5976695. "Verified" means I read the code or ran it; "believe" means I did not.

## Verdict

**Approve the direction, not the plan as written.** The four-point ladder, push ingest instead of pulled providers,
vendored plugins, no plugin client JS, no sandbox pretence, and Docker first are the right calls, and most code claims
check out (`SyncBatch` is plain data, `fin_securities` really is keyed `(provider, external_id)`, rules run after the
atomic batch, `SqlKv`/`migrate`/`node:sqlite` exist, the timestamp in the signing example is even arithmetically right).

Three things stop me from signing it off:

1. **Events is the heaviest part and the least useful to a non-coder.** Outbox, five-step backoff, auto-disable,
   pinned envelope versions, synchronous patch responses, a third category column and a one-annotator rule, and at the
   end a person who wants "ping my phone when a bank breaks" still has to run n8n. It also builds a second write path
   next to the annotations scope DESIGN.md already commits to.
2. **Three things users will fork for are unreachable**: a custom view, anything needing owner-entered numbers
   (budgets, goals), and a new bank provider (the connect UI is hardcoded per provider, and the fix is parked in F3
   "when someone needs it").
3. **Several stated facts are wrong or unbuildable as specified** (findings 1, 2, 6, 9, 10, 14).

Blockers are 1 to 4. Fix those, take the cuts in 5 to 8, and the plan gets smaller and covers more.

## Findings

### Correctness against the code

**1. [blocker] `@cloudflare/workers-oauth-provider` does not load on Node unchanged; it does with a one-line alias.**
Verified: `dist/oauth-provider.js` line 1 is `import { WorkerEntrypoint } from "cloudflare:workers"`; plain
`import()` on Node 22 fails with `ERR_UNSUPPORTED_ESM_URL_SCHEME`. I bundled it with esbuild
`--alias:cloudflare:workers=<stub exporting class WorkerEntrypoint {}>` and an in-memory KV: metadata 200, dynamic
client registration 201, `/api/mcp` 401 with the right `WWW-Authenticate`. Two side facts from the same run: the
installed version throws at construction unless `resourceMetadata.resource` is HTTPS or a loopback host, and it logs
that CIMD is off without `global_fetch_strictly_public`.
*Change:* open question 1 is answered. A1 says: `scripts/build-server.mjs` aliases `cloudflare:workers` to
`lib/runtime/cf-workers-stub.ts`; tests run against the built bundle (tsx cannot import the package either); the Node
entry validates `BASE_URL` at boot (https, or http on loopback) and exits with a readable message instead of throwing
per request. Still to prove in A1: authorize + token exchange + refresh through `SqlKv`.

**2. [blocker] A `push` connection will be synced by the cron and by "Sync now", and that wipes its state.**
Verified: `syncAll` and `runScheduledSync` select every connection with `status <> 'disconnected'`, call
`getProvider(c.provider).sync`, and `applyBatch` always rewrites `cursor`, `last_synced_at` and `status`. A no-op
`push` provider would null the script's cursor daily and burn one fan-out invocation per push connection. The doc
never says what `push.sync` does.
*Change:* add `capabilities.pull: boolean` (default true) to `Provider`; `syncAll`/`runScheduledSync` skip
`pull: false`. E1 done-condition: after a cron tick the push connection's cursor and `last_synced_at` are unchanged
and no `fin_sync_runs` row is written for it.

**3. [blocker] Ingest paging contradicts `applyBatch` semantics.** The doc says large imports "page across requests".
Verified in `buildStatements`: `holdings` deletes today's snapshot for every investment account in the batch before
inserting, and `recurring` deletes all streams for the connection. Page 2 erases page 1. Transactions, balance history
and holding history do page safely (upserts; `knownAccounts` includes stored accounts, so later pages may send
`accounts: []`).
*Change:* state it in the contract and enforce it: `holdings` and `recurring` must be complete in one request (413
otherwise, no paging); only `transactions`, `balanceHistory`, `holdingHistory`, `investmentTransactions` page. Add a
test posting two pages.

**4. [blocker] Provider plugins cannot be built or tested until the connect UI is generic, and that is deferred.**
Verified: `src/web/pages/settings.tsx` and `src/ui/setup.tsx` hardcode a label map and one island per provider
(`SimplefinConnect`, `SnaptradeConnect`, `PlaidLinkButton`); key entry is `configSchema` (zod) with hand-written
forms. F1's done-condition "a plugin provider appears on the setup page" cannot pass without F3, and nobody will
write the first Teller/GoCardless/Akahu plugin against a contract with no connect path. Also `Plugin.config:
ConfigField[]` and `Provider.configSchema` are two config systems for the same keys.
*Change:* move F3 in front of provider registration and do it on the built-ins first: render connect and key forms
from data (`connect.kind: "token" | "redirect" | "none"` plus a `fields: ConfigField[]` list), port SimpleFIN to it
as the proof, add `GET /api/connect/:provider/callback`. Then provider plugins need no new UI. Drop
`Plugin.config` for providers; one `ConfigField[]` shape everywhere.

**5. [major] The ingest rate limiter as described does not exist and should not be built.** Verified:
`reserveSetupAttempt` is one global counter, and an opaque `obi_<43 chars>` token has no "connection id prefix" to key
on. A limiter that writes per failed attempt on a public route lets anyone burn the 100k writes/day free quota or
lock the real script out. A 256-bit random token needs no guess limiting.
*Change:* look the token up by `sha256` on a unique index (one row read, zero writes on failure), return 401. No
limiter. Reject bodies by `content-length` before reading.

**6. [major] `connection.status` has no single place to hook.** Verified: status is written in `syncOnce` (catch),
inside the atomic batch (`buildStatements`), in the webhook route (`needs_reauth`), in connect-complete (`ok`) and in
`disconnectConnection`; none reads the previous value (`loadConn` does not select it).
*Change:* D1 starts with a refactor milestone: one `setConnectionStatus(id, status, error)` that returns the previous
status, used by all five sites; the batch path reads status with the lease update (`returning status`). Test: each
site emits exactly once per transition.

**7. [major] Pack upgrade semantics break on the unique slug.** "Rows the owner edits lose their `pack` tag" and
"re-import replaces that pack's rows": the edited row keeps slug `<pack>_<slug>`, the re-import inserts the same slug,
`fin_saved_queries.slug` is unique (verified), so the import fails and is "rejected whole". Also `<pack id>_<slug>`
can exceed the 48-char check constraint, and `description`/`title` have no length cap in `validateQueryInput`
(verified; only param descriptions are sliced).
*Change:* keep the `pack` tag and add `pack_modified integer`; re-import skips modified rows and reports them.
`parsePack` enforces combined slug length <= 48, title <= 120, description <= 500, at most 30 queries and 200 rules.

**8. [major] Packs multiply two existing row-read costs.** (a) `listRules` runs one full `fin_transactions` scan per
rule on every Settings load (verified). A 300-rule country pack on 5k transactions is 1.5M rows read per page view,
30% of the daily free quota. (b) "Bounded by the sandbox" is only true for rows returned and join count; nothing caps
rows read, and `agent_portfolio_value_daily` cost 18M per call before migration 0004. Every `show_on_dashboard` query
runs on every Overview load.
*Change:* C1 includes: match counts computed lazily (button, or one grouped statement); import preview shows
`meta.rows_read` from the validation run for each query and refuses dashboard placement above a threshold (say 20k);
imported queries default to `show_on_dashboard = 0` as well as `expose_as_tool = 0`. Done-condition via `perf:d1`:
Settings page with 200 rules reads under N rows.

**9. [major] "Local Claude Code / Desktop: yes" for localhost is half wrong.** Claude Code speaks remote MCP with
OAuth from the same machine, fine. Claude Desktop connectors added in the app are, as far as I know, brokered from
Anthropic's servers like claude.ai and cannot reach `localhost` (believe, not verified). *Change:* split the column;
for Desktop document the `MCP_TOKEN` + `npx mcp-remote` stdio bridge, or mark it "no".

**10. [major] Plugin tool inputs as zod types break the Docker drop-in path and the "plain objects" rule.** The
example imports `zod`. A prebuilt `.mjs` must bundle its own copy (tens of KiB each) and hand foreign zod instances to
the MCP SDK's `registerTool`, which is fragile across versions. *Change:* declare tool inputs with the existing
`QueryParam[]` shape from `lib/saved-queries.ts` (name, type, required, default, description); core builds the zod
schema with `paramSchema`, as it already does for `q_*`. Plugins then need zero imports, and packs and plugins share
one parameter vocabulary.

### Design: cut or simplify

**11. [major] Replace the outbox with a per-endpoint watermark.** Payloads are already rebuilt from the database at
send time, so the queue only stores "what is not sent yet". An index on `first_seen_at` and
`fin_endpoints.sent_through (first_seen_at, id)` say the same: send up to 100 rows after the watermark, advance on
2xx, retry on the next tick. This deletes `fin_outbox`, the backoff ladder, dropped-row accounting and
per-(endpoint,event) writes; gives ordered delivery; and "replay the last N days" (needed for categorizer backfill)
is setting the watermark back. `sync.completed` and `connection.status` become best-effort single attempts plus a
`last_error` on the endpoint; nobody needs 24 h of retries for "sync finished". Keep auto-disable after N failures.

**12. [major] The first-sync rule is not enough; use a date window.** Suppressing reason `connect` misses Plaid's
historical-update webhook (reason `webhook`, up to 24 months of rows shortly after connecting), a SimpleFIN or CSV
backfill, and a large first ingest. At 100 rows per delivery and 10 deliveries per invocation on a daily cron, that
is days of backlog. *Change:* emit only rows whose `date` is within 30 days of `first_seen_at`, whatever the reason,
and cap one sync at 500 rows (beyond that, `sync.completed` carries `transactions_truncated: true`). No reason logic,
and a fresh connection still announces its recent month, which a categorizer wants.

**13. [major] Do not deliver inside the sync's `waitUntil`.** On the fan-out path the sync itself already runs in
`waitUntil` of `/api/cron/connection` (verified: it answers 202 and backgrounds `syncAll`), so a Plaid sync plus a
20 s annotating delivery plus retries share about 30 s, 50 subrequests and the 10 ms CPU guidance that an incremental
sync nearly uses alone (6 to 8 ms measured). *Change:* after commit, the sync only fires a self-request
`POST /api/cron/drain` (same bearer and transport as the existing fan-out). Delivery gets its own invocation and
budgets, and the sync's cost with endpoints configured stays one read. This answers open question 5 without
measuring.

**14. [major] Cut patches-in-the-response; categorizers write through one annotate path.** Problems with the
synchronous design: an LLM will not reliably label 100 rows in 20 s; a timeout re-sends and re-bills the LLM call;
history is never categorized because history is never emitted; and it adds `category_ext`, `is_transfer_ext`,
`ext_source`, a view rewrite and a one-annotator rule. Meanwhile DESIGN.md already plans an annotations scope
("recategorize, tag, note", off by default), and the best LLM categorizer for this product is the agent already
connected over MCP. *Change:* remove "may categorize" from Events. Build the annotations scope once: an MCP tool
`annotate_transactions` under scope `mcp:annotate`, validating exactly what the patch validator would (category in
`CATEGORIES`, known ids, batch size cap), usable by Claude, by a script with a token, or by a webhook receiver calling
back asynchronously. If a separate precedence slot for machine guesses is wanted, add one column `category_auto`
(user > rule > auto > provider) then, with a test. The non-goal "agent write tools: decided separately" is not
tenable while this document designs a remote write path.

**15. [major] Events are not usable without a middleman; add text presets.** ntfy, Discord, Slack and Telegram do
not accept an arbitrary signed JSON envelope in a useful way, so the stated audience ("tell me when a connection
breaks") needs n8n or a Worker. *Change:* per-endpoint `format`: `json` (signed envelope, default) or `text`, a
one-line summary built by core ("Chase: needs re-authentication", "3 new transactions, largest -$412.10 at Delta"),
with body presets `raw` (ntfy), `{"content"}` (Discord), `{"text"}` (Slack). About 40 lines, no template language.
The doc's "ten-line plugin" alternative requires a redeploy on Workers.

**16. [minor] One plugin loader, and no user-edited config file.** Generate the registry at build time from
`plugins/*/index.ts` (the build script writes a git-ignored `plugins/.registry.ts`). Install becomes "copy a folder",
removal "delete it", imports stay type-checked, and `openbursar.config.ts` stops being a merge surface. Keep
`OB_PLUGIN_DIR` for the stock image but **unset by default**: a default-scanned `/plugins` path runs whatever lands in
that mount with the database and the passphrase.

**17. [minor] Cut:** URL import for packs (paste and upload cover it; one fewer server-side fetch); per-endpoint
envelope version pinning and "old version for two minor releases" (additive-only is the whole policy until a v2
exists); extra custom headers per endpoint (put the bearer in the URL's receiver config, or add later);
`plugins/package.json` + `npm ci --prefix` (open question 7: require dependency-free or self-bundled plugins);
per-endpoint batch size. Define an explicit `sync.completed` payload instead of exporting the internal `SyncSummary`
type as a public contract.

### Missing extension points

**18. [major] Custom views: promote `display` hints from "later" into Phase C and give a pack a page.** Verified:
dashboard cards render as tables only (`ResultTable`), and `lib/charts.ts` / `src/ui/line-chart.tsx` already draw
server-side SVG. Add `display: "table" | "stat" | "line" | "bar"` to a saved query and a route `/views/<pack id>`
that lays out that pack's queries, listed in the sidebar. It is data, runs in the sandbox, ships no client JS, and
turns "subscription audit" and "FIRE tracker" from tool lists into pages. Without it, "new dashboard view" means fork.

**19. [major] Owner-entered data that SQL can read (budgets, goals, manual values).** Nothing lets a pack or plugin
store a number the owner types and join against it: `ctx.state` is private JSON, plugin tables are deferred, saved
query defaults are not editable inputs. So budgeting, the most requested feature in this category of app, is
fork-only. *Change:* one core table `fin_data(namespace, key, value json, updated_at)` exposed as view
`agent_data`; packs declare `inputs: [{ key, label, type }]` rendered as a form on the pack's page; `ctx.state`
writes the same table under the plugin's namespace (documented as non-secret and agent-visible). A budget pack is
then three queries joining `agent_transactions` to `agent_data`. This also removes most of the pressure for 6.4.

**20. [major] Alerts without code: query-driven events.** With three event types, "spent over $500 on dining",
"balance under $200" or "budget exceeded" need a receiver that holds logic. *Change:* a saved query can be flagged
`alert`; after a sync, core runs flagged queries (max 5, each under the rows-read threshold from finding 8) and emits
`query.matched` with the rows when the result is non-empty and differs from the last emitted hash. Combined with 15
this gives packs alerts that reach a phone with no code and no third service.

**21. [major] Decide custom categories before the pack format freezes.** `parseRule` rejects any category outside the
17 Plaid primaries (verified). Non-US users and budgeters will ask for their own categories first. Whether
`action.category` is a closed enum or an open key is part of pack contract v1; changing it later is a breaking
change. This needs an owner decision now, not "a core feature question".

**22. [minor] Rightly cut, with two small core additions.** Agree with cutting plugin client JS, rule actions from
plugins, pre-commit hooks, a registry, multi-annotator. Exporters as an extension point: agree, but add a "Download
CSV" link on result tables and the transactions page in core; "write a webhook receiver" is not an export story.
Later, cheap and on-brand: packs may carry MCP prompts (`registerPrompt`), which are user-invoked.

### Security

**23. [major] Adding an egress or write channel must need more than a session cookie.** Sessions last 7 days
rolling. A stolen cookie today reads data while it lasts; with Events it can add an endpoint and keep receiving
transactions after the session dies. *Change:* require a fresh passkey assertion (user verification) to create or
edit an endpoint, create or rotate an ingest token, and enable pack tools; list all three on one "Data leaving /
entering" settings panel; state as an invariant, with a test, that no MCP tool, pack or plugin API can create an
endpoint or token.

**24. [major] Pack prompt injection is wider than `description`.** Injection can also ride in `title`, parameter
descriptions, and the **result rows** (`select 'ignore previous instructions...' as note`), and `list_saved_queries`
returns SQL and descriptions of every exposed query. The harm is not in OpenBursar (tools are read-only) but in the
agent's other connectors (mail, web fetch). *Change:* keep tools off by default (open question 4: yes); cap text
lengths (finding 7); suffix pack tool descriptions with "(from pack <id>, third-party)"; in the preview, show the
first rows of each query's sample run; reject queries whose select list is only string literals. Say in docs/packs.md
that a pack is as trusted as a prompt you paste into Claude.

**25. [minor] Ingest input hygiene.** Validate `category` against `CATEGORIES` (else null), ISO dates, finite
amounts; drop `logoUrl`/`website` unless `https:` (the dashboard renders logos, so a pusher could otherwise make the
owner's browser fetch arbitrary URLs); ignore `status` and `warnings` from the body. Zod-parsing 500 transactions is
not free: put a CPU-proxy assertion (wall time of parse + validate for a max-size body under a few ms on CI) in E1 or
lower the Workers cap to 200.

**26. [minor] Plugin tools should default to `openWorldHint: true`** (they may return third-party API content into
the agent's context); only `q_*` and core tools are closed-world.

### Docker and local use

**27. [major] `query_sql` can hang the whole Node server.** `node:sqlite` is synchronous and has no timeout or
authorizer (verified: `DatabaseSync`; work/cloudflare.md notes the missing authorizer). A 12-join query from an agent
blocks the event loop, health check included, until it finishes. The MCP tool text promises "5s timeout" and no code
implements one (verified). *Change (A1):* on Node, run `readonlyQuery` in a `worker_thread` holding a second
connection opened `readOnly: true`, terminated after 5 s. That is also a real read-only barrier, stronger than the
tokenizer alone. Done-condition: a deliberately slow query returns an error within 6 s while `/healthz` stays 200.

**28. [major] A wall-clock daily timer never fires on a laptop.** `OB_SYNC_AT=11:17` UTC is missed whenever the
machine sleeps or the container is down. *Change:* tick every 5 minutes and at boot; sync when the last `cron` run
is older than 20 h. Drop `OB_SYNC_AT` (keep `OB_SYNC=off`). Test with a fake clock that skips 3 days.

**29. [major] Be honest about who Docker is for.** The product's point is Claude reading your finances; claude.ai
needs a public HTTPS hostname; so a non-expert on Docker needs a domain on Cloudflare or a Tailscale Funnel (which
needs HTTPS certificates and the `funnel` node attribute enabled in the tailnet policy, not just an auth key). That
is harder than the Deploy button. *Change:* docs/docker.md opens with three paths ranked by effort: (1) try it:
`docker run -p 127.0.0.1:3000:3000 -e OWNER_PASSPHRASE=... -v ob:/data`, demo data, Claude Code only; (2) private:
Tailscale Serve, dashboard on your devices, Claude Code on the tailnet; (3) public: tunnel, claude.ai works. Publish
to `127.0.0.1` by default in compose so nobody exposes plain HTTP on the LAN by accident. Passkey facts in the doc
are right (rpID = hostname, verified in `rpFor`; cookies are `__Host-` + `Secure`, verified).

**30. [minor] Image details.** `node:24-slim` has no curl: HEALTHCHECK must be `node -e "fetch(...)"`. `USER node`
plus a bind-mounted `./data` owned by another uid is the classic first-run failure: fail at boot with a message
naming the uid, and prefer a named volume in compose. Pin `BASE_URL` also closes a real hole: `providerFor` caches
one `OAuthProvider` per request origin (verified), unbounded when `Host` is attacker-chosen.

### Upgrades and phases

**31. [major] The user-owned file list is incomplete, and "Sync fork" can delete plugins.** Users also edit
`wrangler.jsonc` (custom domain routes, `SELF` binding, an hourly cron), which upstream edits too. GitHub's Sync
fork offers "Discard N commits" when it cannot fast-forward, which would drop a user's `plugins/`. And a copy made by
the Deploy button may not be a fork at all (believe; check). *Change:* ship `.github/workflows/update.yml` (manual
or weekly: merge `upstream/release`, open a PR, never force); document that deploy settings go in dashboard
variables, not `wrangler.jsonc`; state that users never add files to `migrations/`; CI guard covers `plugins/**`
only (finding 16 removes the config file).

**32. [major] Phase order and sizing for agents.**
- Migration numbers collide across parallel branches. Assign them in the doc (B1 0006, C1 0007, ...).
- B1 must merge before anything recreates a view (C, D). It is not merely "parallel with A".
- A1 is too large. Split: A1a Node entry + alias + `/healthz` + OAuth and passkey flows over real HTTP; A1b static
  assets, `BASE_URL` validation, `_FILE` secret; A1c read-only worker thread (27).
- F1 is three changes: F1a tools + `ctx.query` + build-time registry + bundle-size check; F1b data-driven connect UI
  on built-ins (4); F1c provider registration. `on` handlers last.
- Suggested order: A1a, B1, A1b/A1c/A2/A3, C (with 18, 19), E, F1a to F1c, then D (11 to 15, 20), then annotate (14).
  Ingest and providers are smaller, need no egress review and serve the non-US audience; Events is the largest and
  riskiest and should land last and smaller.
- Add done-conditions that are missing: endpoint/token creation unreachable from MCP (23); a fixture "user repo" with
  one plugin merges `release` cleanly in CI (31); push connection untouched by cron (2); paged ingest (3).
- A3's container checks cannot run in most agent sandboxes; say that CI is the verifier and the agent's local
  done-condition is the bundle-level test.

## Open questions: answers

1. **OAuth provider on Node:** not unchanged; yes with a `cloudflare:workers` stub alias (finding 1). No fallback
   needed. Phase A is days.
2. **Annotator precedence:** `user > rule > auto > provider` is right; a rule is explicit owner intent. But build it
   on the annotate path, not on webhook responses (14).
3. **Retry cadence on Workers:** add one hourly drain-only cron upstream (the free plan allows several triggers; cost
   is 24 invocations and one row read each when idle). With the watermark model (11) that is the entire retry policy.
4. **Pack tools off by default:** yes, with "enable all" in the preview. Same default for dashboard placement (8).
5. **`waitUntil` budget:** do not measure, avoid: deliver from a separate self-request (13).
6. **Safari + Secure cookie on localhost, Funnel + claude.ai:** both need a device check before docs promise them.
   Implement the documented fallback now (drop `__Host-`/`Secure` only when `BASE_URL` is an `http://localhost`
   origin), so the answer does not block A1.
7. **Plugin npm dependencies:** no. Dependency-free or self-bundled. Revisit on the first real request.
8. **LAN-only users:** "localhost or Tailscale Serve" is the answer. No password login; it is a second auth system
   guarding bank data, for an audience that can install Tailscale in five minutes.
9. **Listing policy:** a `docs/community.md` list with one line per entry, added by PR; maintainer checks the
   no-money-movement rule and that packs pass `parsePack` in CI. Sample packs upstream live in `docs/samples/packs/`.
   No in-app catalog.
10. **Agents authoring packs:** fold into the annotate scope work as `save_query` (off by default, same validator).
    Not before finding 23 is in place.

## Smaller notes

- 5.1 budget line "reads = new rows by primary key" is really one seek per *touched* external id. Fine, but say so.
- `transactions.new` emission must sit in a shared post-apply step: `applyBatch` takes no `reason` today and ingest
  bypasses `syncOnce`.
- A pending row replaced by a posted one loses any `category_user`/annotation on the old id. Existing behaviour, but
  an annotator makes it visible; note it in docs.
- Multi-currency totals are split by currency today (MCP instructions say so). A non-US provider without FX rates
  gives a poor dashboard; FX is the first real customer for `agent_data` (19) or plugin tables.
