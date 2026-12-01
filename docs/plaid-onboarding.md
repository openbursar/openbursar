# Plaid onboarding experience (design)

> **Historical design note.** This is the plan written before the setup page was built. The shipped app differs:
> setup is a checklist, not a wizard; the button is **Test and save keys**; settings live in `fin_settings`; there is
> no `OWNER_EMAILS`, `TOKEN_ENC_KEY`, `/api/setup/*` or `/api/sync-status`; and there is no staged progress panel (the checklist shows a simple
> "Importing…" indicator) or go-live checklist. For how setup works today, read [setup.md](setup.md) and [plaid.md](plaid.md).

**Goal:** get a new user from "just deployed" to "their AI assistant answered a question about their money" in under 10 minutes, **before** Plaid approves them for Production (that approval can take days). Then make going live a guided, copy-paste process.

## Principles

1. **Sandbox first, with no Plaid Link required.** One click creates a test bank server-side with `/sandbox/public_token/create`. Data appears immediately, and the user can try the dashboard and their AI assistant on it right away.
2. **Keys go in the app, not the deploy form.** You can deploy with nothing but `OWNER_EMAILS`. Plaid keys are pasted on the setup page, validated on the spot, and stored encrypted in `fin.settings`. Env vars still override, for people who prefer them. Switching Sandbox → Production is a form change, with no redeploy.
3. **Every error comes with a fix.** Plaid error codes are mapped to plain language and a next step, e.g. `INVALID_API_KEYS` → "This secret is for Production but the environment is set to Sandbox."
4. **Show progress.** The first sync takes minutes, so a live progress panel shows what is happening instead of an empty page.

## Setup wizard (`/setup`, shown until complete; reachable later from Settings)

```
① Plaid keys ──► ② Try it with a test bank ──► ③ Connect an AI  ──► ④ Go live ──► ⑤ Connect real accounts
   (2 min)          (1 click)                    (1 min)               (guided)      (Plaid Link)
```

### ① Plaid keys
- A short explainer, a "Create a free Plaid account" link, and an animated GIF showing where **Developers → Keys** is.
- Fields: `client_id`, `secret`, environment (Sandbox / Production).
- **Test keys** button: the server calls `/institutions/get` (count 1) with the pasted keys. It shows a green check, or the mapped error and the fix.
- Saved encrypted in `fin.settings` with `TOKEN_ENC_KEY`. That key is derived automatically if not provided; see the design review for how.

### ② Try it with a test bank (Sandbox)
- **"Add test bank"**: the server calls `/sandbox/public_token/create` (First Platypus Bank, with Transactions and Investments products), exchanges the token, and syncs.
- A live progress panel: *Creating test bank ✓ → Found 9 accounts ✓ → Loading transactions… (Plaid backfills in the background; usually under 1 min in Sandbox) → Holdings ✓*
- Links to the dashboard when done.

### ③ Connect an AI assistant
- Shows the MCP URL with a copy button, plus a tab per common client, each with exact steps.
- **"Waiting for connection…"** turns green the first time an MCP request succeeds. The app records the last MCP call per client.
- Suggested first prompt with a copy button: *"Give me an overview of my finances."*

### ④ Go live (Production checklist)
Each item has a checkbox and copy buttons:
1. Request Production access in the Plaid dashboard (deep link).
2. Enable products: **Transactions**, **Investments**.
3. Use-case text to paste into Plaid's form: *"Personal, single-household finance dashboard. Read-only. Self-hosted; data is stored in my own database and not shared with third parties."*
4. **Allowed redirect URI** to register: `https://<app>/plaid/oauth-return`, computed and shown with a copy button. Required for OAuth banks (Chase, Schwab, Capital One, …).
5. Complete Plaid's OAuth institution registration if prompted. Plaid emails about this, so the step links to Plaid's docs.
6. Paste the Production secret → **Test keys** → switch environment.
7. "Remove test bank?" calls `/item/remove`.

### ⑤ Connect real accounts
- One primary **Connect an account** button. A link token is created with `products: [transactions]` and `optional_products: [investments]`. A secondary link handles brokerages that don't support transactions, using `products: [investments]`.
- Plaid Link opens in a modal. On success, the same live progress panel appears, and the account appears in the list as it syncs.
- OAuth banks: Plaid redirects back to `/plaid/oauth-return`, which resumes Link with `receivedRedirectUri`.

## Connections page (Settings → Accounts)

Each connection is a card:

```
┌──────────────────────────────────────────────────────────────┐
│ ● Northwind Bank                       Synced 12 min ago   ⋯ │
│   Everyday Checking ••4821   $8,204.11                       │
│   High-Yield Savings ••9930  $24,950.00                      │
└──────────────────────────────────────────────────────────────┘
┌──────────────────────────────────────────────────────────────┐
│ ▲ Contoso Card — needs attention               [ Reconnect ] │
│   The bank asked you to sign in again (ITEM_LOGIN_REQUIRED). │
└──────────────────────────────────────────────────────────────┘
```

- **Reconnect** opens Link in update mode. There is no data loss and the cursor is kept.
- Menu: *Sync now*, *Hide account from totals*, *Rename*, **Remove connection**. Removal calls `/item/remove` so Plaid stops billing, then deletes the data after a confirmation that offers to keep history.
- Problems are surfaced in three places: a banner on every dashboard page, `overview.data.connections` in MCP (so the agent can say "your Contoso Card connection needs re-login"), and optional email later.

## Plaid error → message map (excerpt)

| code | message | action |
|---|---|---|
| `INVALID_API_KEYS` | Those keys don't match. Check that the secret is for the selected environment. | back to ① |
| `ITEM_LOGIN_REQUIRED` | Your bank needs you to sign in again. | Reconnect |
| `PENDING_EXPIRATION` | Access expires soon; reconnect to keep syncing. | Reconnect |
| `INSTITUTION_NOT_RESPONDING` / `INSTITUTION_DOWN` | The bank is having issues; we'll retry automatically. | none |
| `PRODUCTS_NOT_SUPPORTED` | This institution doesn't provide that data (normal for some accounts). | none |
| `INVALID_PRODUCT` / `PRODUCT_NOT_ENABLED` | Your Plaid account doesn't have Investments enabled. | link to Plaid dashboard |
| `ADDITIONAL_CONSENT_REQUIRED` | Grant access to more data for this bank. | Reconnect (update mode) |

## Implementation notes

- New table `fin.settings(key text primary key, value_enc text)`. `lib/plaid.ts` reads keys from env first, then settings.
- New routes: `POST /api/setup/plaid-keys` (validate and save), `POST /api/setup/sandbox-item`, `GET /api/sync-status` (latest sync_runs and per-item progress, polled every 2s by the progress panel), `POST /api/plaid/remove`.
- Page `/plaid/oauth-return` reinitializes Link with the stored link token.
