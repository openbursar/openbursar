# Setup

## 1. Plaid

1. Create an account at [dashboard.plaid.com](https://dashboard.plaid.com).
2. Under **Developers → Keys**, copy your `client_id` and the **Sandbox** secret.
3. Start with `PLAID_ENV=sandbox`. Plaid Link offers test banks there; log in with `user_good` / `pass_good`.

To connect real accounts, see [plaid.md](plaid.md).

## 2. Deploy

Click **Deploy with Vercel** in the README. During the flow:

- **Supabase**: accept the integration. Vercel creates the project and fills in the database and auth environment variables.
- **Environment variables**:

| name | value |
|---|---|
| `PLAID_CLIENT_ID` | from Plaid |
| `PLAID_SECRET` | from Plaid (it must match `PLAID_ENV`) |
| `PLAID_ENV` | `sandbox` or `production` |
| `OWNER_EMAILS` | e.g. `you@example.com,partner@example.com` |
| `TOKEN_ENC_KEY` | output of `openssl rand -hex 32`. **Back this up.** Losing it means reconnecting every account. |
| `CRON_SECRET` | output of `openssl rand -hex 32` |

The first build runs the database migrations automatically.

## 3. Supabase Auth settings

Open your project in the Supabase dashboard. The app's setup checklist links to each of these pages:

1. **Authentication → URL Configuration**
   - Site URL: `https://<your-app>.vercel.app`
   - Redirect URLs: add `https://<your-app>.vercel.app/auth/callback`
2. **Authentication → OAuth Server**
   - Enable the OAuth server
   - Authorization path: `/oauth/consent`
   - Enable **Dynamic client registration**. claude.ai needs it to register itself.
3. **Authentication → Sign In / Providers**: Email is on by default. Optionally turn off "Allow new users to sign up" once you've signed in. Only `OWNER_EMAILS` can use the app either way.

## 4. Connect accounts

Sign in, go to **Settings → Connect account**, and pick *Bank or card* or *Brokerage*. The first sync starts right away. Transaction history can take a few minutes to backfill.

## 5. Connect Claude

See [connect-claude.md](connect-claude.md).

## Optional settings

| name | purpose |
|---|---|
| `MCP_TOKEN` | Static bearer token for Claude Code, scripts or testing. Skips OAuth. |
| `BASE_URL` | Set this if you use a custom domain. Defaults to the Vercel production URL. |
| `PLAID_REDIRECT_URI` | Required by some OAuth banks in Production. Register it in the Plaid dashboard as well. |
| `PLAID_COUNTRY_CODES` | Defaults to `US` |
