# Security model

**Scope.** One deployment serves one household. The threat model covers a leaked database, a leaked MCP token, a malicious MCP client or prompt, and Plaid webhook spoofing.

| asset | protection |
|---|---|
| Plaid access tokens | AES-256-GCM using `TOKEN_ENC_KEY` (an env var, never in the DB). A database dump alone is useless. |
| Financial data | `fin` schema isn't exposed by the Supabase Data API, RLS is on with no policies, and `anon`/`authenticated` have no grants. |
| Dashboard | Supabase Auth session, restricted to `OWNER_EMAILS`. |
| MCP | OAuth 2.1 access tokens issued by Supabase Auth (JWT, verified via JWKS), for owners only, after explicit consent. Optional static `MCP_TOKEN`. |
| `query_sql` | Separate Postgres login (`agent_reader`) that can only SELECT from `agent.*` views. Runs in a read-only transaction with a 5s timeout and a 500-row cap. A separate login means `SET ROLE` can't escalate. |
| Webhooks | Plaid's ES256 JWT is verified, including the body SHA-256 and a 5-minute max age. |
| Cron | `CRON_SECRET` bearer. |

**No money movement.** Only Plaid Transactions and Investments are requested. No payment, transfer or trading APIs are used.

**Prompt injection.** Transaction descriptions are attacker-influenced text (e.g. a merchant name). The MCP tools are read-only, and `refresh` can only trigger a sync, so the worst case is an agent being misled about your data, not data leaving through this server. Be careful about combining this connector with tools that can send data elsewhere.

**Reporting.** Use GitHub Security Advisories on this repo.
