# Setup

## 1. Deploy

Click **Deploy with Vercel** in the README. During the flow:

- **Supabase**: accept the integration. It creates a Supabase project and sets the database and auth environment variables (`POSTGRES_URL`, `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, …).
- **`OWNER_EMAILS`**: the email address(es) allowed to sign in, comma-separated. This is the only value you type.

The first build creates the database schema. Then open your deployment: it sends you to **/setup**, which checks each step for you.

## 2. Supabase sign-in settings (one-time)

In the Supabase dashboard for the new project:

1. **Authentication → URL Configuration**
   - **Site URL**: `https://<your-app>.vercel.app`
   - **Redirect URLs**: add `https://<your-app>.vercel.app/auth/callback`
2. Optional: under **Authentication → Emails → Magic Link**, add `{{ .Token }}` to the template so the email also contains a 6-digit code. Handy when you read email on another device.

Then sign in on your site with an `OWNER_EMAILS` address.

> Supabase's built-in email sender is rate-limited (a few emails per hour). That's fine for one or two owners. For more, configure custom SMTP in Supabase.

## 3. Choose a data source

On the setup page, pick one:

- **Recommended: SimpleFIN for banks + SnapTrade for investments.** No approval needed. SimpleFIN is about $15/year ([simplefin.md](simplefin.md)); SnapTrade Personal is free ([snaptrade.md](snaptrade.md)). The setup page links to **Settings → Data sources**, where you paste each one's token or keys.
- **Plaid (advanced, all-in-one)**: 24 months of history and categories, but it needs a Plaid developer account and Production approval before real accounts work. Under **Use Plaid instead**, create a free account at [dashboard.plaid.com](https://dashboard.plaid.com), copy `client_id` and the **Sandbox** secret from **Developers → Keys**, paste them in, and click **Test and save**. The keys are validated and stored encrypted in your database.
- **Demo data**: try it now with a fictional household with 13 months of history. Remove it from Settings whenever you like.

## 4. Connect an account

- **SimpleFIN**: paste the setup token from the SimpleFIN Bridge (the setup page shows the form). SnapTrade is connected from **Settings → Data sources**.
- **Plaid Sandbox**: click **add a test bank instantly**, or use Plaid Link with `user_good` / `pass_good`.
- **Plaid Production**: see [plaid.md](plaid.md). Once approved, paste your Production secret in **Settings → Data sources** (no redeploy needed) and connect your real accounts.

## 5. Connect Claude

1. In Supabase, open **Authentication → OAuth Server**:
   - enable the OAuth server
   - set **Authorization path** to `/oauth/consent`
   - enable **Dynamic client registration**
2. If the setup page says so, switch **Project Settings → JWT Keys** to asymmetric signing keys. New projects already use them.
3. Add `https://<your-app>/api/mcp` as a custom connector. See [connect-claude.md](connect-claude.md).

## Optional environment variables

| name | purpose |
|---|---|
| `CRON_SECRET` | Recommended. Vercel sends it to the daily-sync route. Without it, that route is open but limited to one run every 6 hours. |
| `MCP_TOKEN` | Static bearer token for Claude Code, scripts or testing, without OAuth. |
| `TOKEN_ENC_KEY` | Use your own master secret instead of deriving one from `SUPABASE_SECRET_KEY`. |
| `PLAID_CLIENT_ID`, `PLAID_SECRET`, `PLAID_ENV` | Set Plaid keys through env instead of the app. These override saved keys. |
| `PLAID_REDIRECT_URI` | Required by some OAuth banks in Production. Register it in Plaid too. |
| `PLAID_COUNTRY_CODES` | Defaults to `US`. |
| `BASE_URL` | Your custom domain. Defaults to the Vercel production URL. |
| `MIGRATE_ON_PREVIEW` | Set to `1` only if preview deployments use their own database. |

## Important: the master secret

Provider keys and bank tokens are encrypted with a key derived from `SUPABASE_SECRET_KEY`, or from `TOKEN_ENC_KEY` if you set it. If that secret is rotated, the setup page will say so. You'll need to re-enter your provider keys and reconnect your accounts; your history is kept.
