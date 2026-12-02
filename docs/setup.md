---
slug: "cloudflare"
title: "Set up OpenBursar on Cloudflare"
time: "About 10 minutes"
cost: "Workers Free plan works; Workers Paid is $5/month"
needs: "Cloudflare and GitHub accounts, a password manager, a device with a passkey"
outcome: "Your own site, claimed with a passkey, with a data source chosen"
time_checked: false  # estimate; time it on a clean account before publishing
---

# Set up OpenBursar on Cloudflare

This guide takes you from the **Deploy to Cloudflare** button to a working site that your AI assistant can read. It takes about 10 minutes, plus whatever your data source needs (Plaid's Sandbox works straight away).

## What you need first

- A [Cloudflare account](https://dash.cloudflare.com/sign-up). The Workers Free plan works. Workers Paid ($5/month) gives more headroom: the free plan has a tight CPU limit per request, and a first full history import or a cold dashboard load can run into it.
- A GitHub account. Cloudflare copies OpenBursar into it.
- A password manager, for your passphrase.
- A phone or computer that can hold a passkey (Face ID, Touch ID, Windows Hello, or a password manager that stores passkeys).

## 1. Deploy

1. Click **Deploy to Cloudflare** in the [README](../README.md), or open `https://deploy.workers.cloudflare.com/?url=https://github.com/openbursar/openbursar`.
2. Cloudflare asks for one secret, **`OWNER_PASSPHRASE`**. Choose one long random phrase: at least 12 characters, ideally 20 or more. Save it in your password manager now. It is your setup code (you type it once, to claim the site) and the root of the key that encrypts your bank credentials.
3. Start the deploy. Cloudflare then:
   - copies the repository into your GitHub account,
   - creates a D1 database (`DB`) and a KV namespace (`OAUTH_KV`) and connects them to the Worker,
   - sets up Workers Builds, so every push to your copy redeploys it. The build command is `npm run build`; the deploy command is `npm run deploy`, which deploys the Worker and applies database migrations.

> **Want your own domain?** Add it before you create your passkey in step 2. Passkeys are tied to the site's address, so moving later means claiming the site again and reconnecting your AI assistant.

**What you should see now:** a finished build, and a Worker URL such as `https://openbursar.<your-subdomain>.workers.dev`.

## 2. Claim the site

1. Open your Worker's URL. Because nobody owns the site yet, it shows a sign-in page that asks for your setup code.
2. Enter your `OWNER_PASSPHRASE` and create a passkey when your browser asks.

After that, your passkey signs you in. You can add more passkeys, or remove one, in **Settings → Security**; the last one can't be removed. The setup code stops working once the site is claimed. Wrong codes are limited to 5 tries every 15 minutes, counted for everyone together, so claim your site soon after deploying.

**What you should see now:** the Overview page with a setup checklist. The first four steps (secret, database, encryption key, sign-in) are already ticked.

**Lost your passkey?** In the Cloudflare dashboard, open **Workers & Pages →** your Worker **→ Settings → Variables and Secrets**, and add or change the secret `RESET_OWNER` to any new value. Then open your site straight away and claim it again with your setup code: the reset happens on the first page load, and until you claim it, anyone who knows your setup code could. (If you think your passphrase leaked, change `OWNER_PASSPHRASE` first.) Your accounts, history and stored credentials are kept. Passkeys, dashboard sessions and connected AI apps are removed, so approve each assistant again. `MCP_TOKEN` is not affected. Setting the same value again does nothing.

## 3. Choose a data source

The setup checklist offers:

- **Plaid (default):** banks, cards and brokerages in one, with up to 24 months of history and categories. Paste your keys from [dashboard.plaid.com](https://dashboard.plaid.com) and click **Test and save keys**. Sandbox works right away; for real accounts, apply for Plaid's free [Trial plan](https://plaid.com/docs/account/billing/#trial-plans) (US and Canada, up to 10 bank connections). Approval is usually quick. See [Plaid: from Sandbox to Production](plaid.md).
- **SimpleFIN + SnapTrade:** no approval needed. SimpleFIN costs about $15/year and covers banks and cards ([SimpleFIN](simplefin.md)); SnapTrade Personal is free and covers brokerages ([SnapTrade (investments)](snaptrade.md)). You paste each one's token or keys in **Settings → Data sources**.
- **CSV import:** for exports from a bank, Mint, YNAB or Quicken. See [Importing CSV files](csv-import.md).
- **Demo data:** a fictional household with 13 months of history, to try everything before you connect a bank. Remove it in Settings whenever you like.

## 4. Connect an account

- **Plaid Sandbox:** click **add a test bank instantly**, or use **Connect a bank or card** with `user_good` / `pass_good`.
- **Plaid Production:** paste your Production secret on the setup page or in **Settings → Data sources**. No redeploy is needed. Banks that sign you in on their own site (Chase, Bank of America, and others) need the redirect address `https://<your-site>/plaid/oauth-return` registered in Plaid; the setup page shows it with a copy button. Details in [Plaid: from Sandbox to Production](plaid.md#production).
- **SimpleFIN:** paste the setup token from the SimpleFIN Bridge. Connect SnapTrade in **Settings → Data sources**.

Your data then syncs once a day (a Cron Trigger at 11:17 UTC) and whenever Plaid reports new data.

**What you should see now:** your accounts on the Overview page, and the "connect your first account" step ticked.

## 5. Connect your AI assistant

Add `https://<your-site>/api/mcp` to your AI assistant as a custom connector and approve it with your passkey. Steps for Claude Duet, dots in ChatGPT, Muse, Claude, ChatGPT, terminal agents and other MCP clients are in [Connect your AI assistant](connect-your-assistant.md). There is nothing to configure on the Cloudflare side.

## Optional: put Cloudflare Access in front

[Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/policies/access/) can add a second sign-in in front of the dashboard. If you use it, leave these paths open, because your AI assistant, your data provider and the daily sync call them without a browser session:

- `/api/mcp`, `/token`, `/register` and `/.well-known/*` (your AI assistant),
- `/api/webhooks/*` (Plaid),
- `/api/cron/*` (the daily sync calls your own site; if this is blocked, the sync quietly falls back to running in one request, which can hit Cloudflare's per-request limits when you have many connections),
- `/healthz` (optional, for uptime checks).

Most of these check their own credentials: `/api/mcp` needs an OAuth token or `MCP_TOKEN`, `/token` needs a valid authorization code, `/api/webhooks/*` needs Plaid's signature, and `/api/cron/*` needs a token derived from `OWNER_PASSPHRASE`. `/register`, `/.well-known/*` and `/healthz` are public by design and show no financial data. Keep everything else, including `/login` and `/authorize`, behind Access: the consent page opens in your own browser, which is already signed in to Access.

## Updates

Your copy was created from the upstream repository. To update, pull from its `release` branch: on GitHub, click **Sync fork**, or open a pull request from `openbursar/openbursar` `release` into your copy. Merging starts a build, and `npm run deploy` applies any new migrations. Your data is untouched.

## Environment variables

Set these under **Workers & Pages →** your Worker **→ Settings → Variables and Secrets**. Cloudflare deploys a new version of the Worker when you save; if it doesn't, trigger a deploy from the dashboard.

| Name | Purpose |
|---|---|
| `OWNER_PASSPHRASE` | Required. Setup code and encryption root (see below). At least 12 characters. |
| `RESET_OWNER` | Recovery: a new value removes the owner and passkeys so you can claim the site again. |
| `MCP_TOKEN` | A fixed bearer token (16+ characters) for scripts and clients without OAuth. See [Connect your AI assistant](connect-your-assistant.md#without-oauth-a-static-token). |
| `PLAID_CLIENT_ID`, `PLAID_SECRET`, `PLAID_ENV` | Set Plaid keys here instead of in the app. Used only when both the client ID and the secret are set; they then override saved keys. |
| `PLAID_REDIRECT_URI` | Override the bank sign-in return address (default `https://<your-site>/plaid/oauth-return`). Register it in Plaid too. |
| `PLAID_COUNTRY_CODES` | Defaults to `US`. |
| `PLAID_LANGUAGE` | Language for Plaid Link. Defaults to `en`. |
| `BASE_URL` | Your public address. Recommended once you've settled on one. Without it, the site uses the address of your last dashboard visit for webhooks and the daily sync. |

## Important: the passphrase

Provider keys and bank tokens are encrypted with keys derived from `OWNER_PASSPHRASE`. If you change it:

- every dashboard session is signed out,
- stored provider credentials can't be decrypted, so re-enter your provider keys and reconnect your accounts (your history is kept),
- your passkeys still work,
- connected AI apps and `MCP_TOKEN` keep working. To cut them off, revoke them in **Settings → AI access (MCP)** and change `MCP_TOKEN`,
- nothing is re-encrypted, so a database export made earlier can still be read with the old passphrase, and putting the old passphrase back restores access.

If you are changing it because it may have leaked, also rotate your keys at Plaid, SimpleFIN and SnapTrade. To reset your passkeys, use `RESET_OWNER` instead.

## Local development

```bash
npm install
cp .dev.vars.example .dev.vars   # set OWNER_PASSPHRASE to any 12+ character string
npm run migrate:local            # apply migrations to a local D1
npm run dev                      # build the client bundle and run in the local Workers runtime
```
