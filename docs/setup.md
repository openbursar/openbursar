# Setup

You need a [Cloudflare](https://dash.cloudflare.com/sign-up) account, a GitHub account and a data provider (below). The Workers Free plan works. Workers Paid ($5/month) is recommended: free Workers have a tight CPU limit per request and a 3 MiB bundle limit, and a first full history import or a cold dashboard load can run into them.

## 1. Deploy

Click **Deploy to Cloudflare** in the README (or open `https://deploy.workers.cloudflare.com/?url=https://github.com/openbursar/openbursar`). Cloudflare will:

- copy the repo into your GitHub account,
- create the D1 database (`DB`) and KV namespace (`OAUTH_KV`) and bind them to the Worker,
- set up Workers Builds, so each push to your copy redeploys it. Build command: `npm run build`. Deploy command: `npm run deploy`, which deploys the Worker and applies the D1 migrations.

It asks for one secret, **`OWNER_PASSPHRASE`**: 12 or more characters, ideally 20+. Choose something long and random and store it in your password manager. It is your setup code (you type it once to claim the site) and the root of the key that encrypts your provider credentials.

When the build finishes, open your Worker's URL, `https://openbursar.<your-subdomain>.workers.dev`. It sends you to **/setup**, which checks each step for you.

> Passkeys are tied to the site's address. If you want a custom domain, add it before you create your passkey; changing the address later means new passkeys and re-adding Claude.

## 2. Claim the site

On first visit, enter your setup code (`OWNER_PASSPHRASE`) and create a passkey. Face ID, Touch ID, Windows Hello or your password manager signs you in from then on. You can add more passkeys, or remove one, in **Settings → Security**. The last passkey can't be removed.

The setup code only works until the site is claimed. After that, signing in needs a passkey.

**Lost your passkey?** In the Cloudflare dashboard, open Workers & Pages → your Worker → Settings → Variables and Secrets, and add or change the secret `RESET_OWNER` to any new value. Reload the site and claim it again with your setup code. Your accounts and history are kept, but every signed-in session and connected AI app is signed out. Setting the same value again does nothing.

Optional hardening: put [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/policies/access/) in front of the site. Leave `/api/mcp`, `/authorize`, `/token`, `/register`, `/.well-known/*` and `/api/webhooks/*` reachable so Claude and your provider can still call them.

## 3. Choose a data source

On the setup page, pick one:

- **Plaid (default)**: banks, cards and brokerages in one, with up to 24 months of history and categories. Create a free account at [dashboard.plaid.com](https://dashboard.plaid.com), copy `client_id` and the **Sandbox** secret from **Developers → Keys**, paste them in the setup page and click **Test and save keys**. The keys are validated and stored encrypted in your database. Sandbox works right away. For real accounts you need Production access; the free Trial plan covers up to 10 connected institutions, for the life of the account. Details: [plaid.md](plaid.md).
- **SimpleFIN + SnapTrade**: no approval needed. SimpleFIN is about $15/year and covers banks and cards ([simplefin.md](simplefin.md)); SnapTrade Personal is free and covers brokerages ([snaptrade.md](snaptrade.md)). The setup page links to **Settings → Data sources**, where you paste each one's token or keys.
- **CSV import**: for exports from a bank, Mint, YNAB or Quicken. See [csv-import.md](csv-import.md).
- **Demo data**: a fictional household with 13 months of history. Remove it from Settings whenever you like.

## 4. Connect an account

- **Plaid Sandbox**: click **add a test bank instantly**, or use Plaid Link with `user_good` / `pass_good`.
- **Plaid Production**: paste your Production secret on the setup page or in **Settings → Data sources**. No redeploy needed. Then connect your real accounts.
  - Banks that sign in on their own site (Chase, Bank of America, …) need a redirect URI. In Plaid, open **Developers → API → Allowed redirect URIs** and add `https://<your-site>/plaid/oauth-return`. The setup page shows the exact value to copy.
- **SimpleFIN**: paste the setup token from the SimpleFIN Bridge. SnapTrade is connected from **Settings → Data sources**.

Your data syncs daily (a Cron Trigger runs at 11:17 UTC) and when Plaid sends a webhook.

## 5. Connect Claude

Add `https://<your-site>/api/mcp` as a custom connector in claude.ai, then approve it with your passkey. See [connect-claude.md](connect-claude.md). Nothing to configure on the Cloudflare side.

## Updates

Your copy was created from the upstream repo. Pull updates from its `release` branch: on GitHub use **Sync fork**, or open a pull request from `openbursar/openbursar` `release` into your copy. Merging triggers a build, and `npm run deploy` applies any new migrations. Your data is untouched.

## Optional environment variables

Set these under Workers & Pages → your Worker → Settings → Variables and Secrets, then redeploy.

| name | purpose |
|---|---|
| `OWNER_PASSPHRASE` | Required. Setup code and encryption root (see below). |
| `RESET_OWNER` | Recovery: a new value wipes the owner and passkeys so you can claim again. |
| `MCP_TOKEN` | Static bearer token (16+ characters) for Claude Code or scripts, without OAuth. |
| `PLAID_CLIENT_ID`, `PLAID_SECRET`, `PLAID_ENV` | Set Plaid keys through env instead of the app. These override saved keys. |
| `PLAID_REDIRECT_URI` | Override the OAuth return URL (defaults to `<your-site>/plaid/oauth-return`). Register it in Plaid too. |
| `PLAID_COUNTRY_CODES` | Defaults to `US`. |
| `BASE_URL` | Your public origin, if it can't be detected (webhooks, MCP URL). Defaults to the address the app is served from. |

## Important: the passphrase

Provider keys and bank tokens are encrypted with keys derived from `OWNER_PASSPHRASE`. If you change it, everyone is signed out, and stored provider credentials can't be decrypted. Re-enter your provider keys and reconnect your accounts; your history is kept. Changing it does not by itself reset your passkeys; use `RESET_OWNER` for that.

## Local development

```bash
npm install
cp .dev.vars.example .dev.vars   # set OWNER_PASSPHRASE
npm run migrate:local
npm run preview
```
