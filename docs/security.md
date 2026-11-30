# Security model

**Scope.** One deployment serves one household. The threat model covers a leaked database, a leaked MCP token, a malicious MCP client or prompt, and Plaid webhook spoofing.

| asset | protection |
|---|---|
| Provider credentials (Plaid access tokens, SimpleFIN and SnapTrade keys) | AES-256-GCM. The key is derived (HKDF) from `OWNER_PASSPHRASE`, a Worker secret that is never stored in D1. A database export alone is useless. |
| Financial data | Lives in your D1 database, which has no public endpoint. Only your Worker is bound to it. Money is stored as integer cents. |
| Dashboard | Passkey (WebAuthn) sign-in. Sessions are signed cookies (`__Host-`, HttpOnly, Secure, SameSite=Lax): 7 days idle, 60 days at most. Cloudflare Access in front is optional extra hardening. |
| Claiming the site | Needs the setup code (`OWNER_PASSPHRASE`). Wrong guesses are limited to 5 per 15 minutes, counted before the comparison so parallel guesses can't beat it. After the first claim the code no longer works. |
| MCP | OAuth 2.1 (PKCE S256, dynamic client registration) with a consent page that only a signed-in owner can approve. It shows the app's real redirect host. Access tokens last 1 hour, refresh tokens 30 days. Optional static `MCP_TOKEN` for scripts. |
| `query_sql` | One `SELECT` over the `agent_*` views only. D1 has no read-only logins, so a validator enforces this: single statement, no comments, no writes or `PRAGMA`/`ATTACH`, no access to internal tables, and a 500-row cap. It is covered by tests that try to escape it. |
| Webhooks | Plaid's ES256 JWT is verified, including the body SHA-256 and a 5-minute max age. |
| Cron | Runs as a Cloudflare Cron Trigger inside the Worker. It is not an HTTP endpoint you have to protect. |

**Revocation.** Revoking a connected app in **Settings → AI access** deletes its grant. Its access token stops working immediately and its refresh token is rejected.

**Ownership.** There is a single owner row. Sessions and MCP grants are bound to it, so resetting the owner (`RESET_OWNER`) invalidates all of them. Anyone who can edit your Worker's secrets already controls the deployment, so recovery adds no new trust.

**Passkeys and your address.** A passkey only works on the hostname where it was created. Choose your final domain before you set one up. Changing it later means creating new passkeys (use `RESET_OWNER`) and re-adding Claude.

**Changing `OWNER_PASSPHRASE`.** Everyone is signed out and stored provider credentials can't be decrypted until you re-enter them. Use a long random passphrase and keep it in a password manager.

**No money movement.** Only read access to transactions, balances and holdings is requested. No payment, transfer or trading APIs are used.

**Prompt injection.** Transaction descriptions are attacker-influenced text (e.g. a merchant name). The MCP tools are read-only, and `refresh` can only trigger a sync, so the worst case is an agent being misled about your data, not data leaving through this server. Be careful about combining this connector with tools that can send data elsewhere.

**Reporting.** Use GitHub Security Advisories on this repo.
