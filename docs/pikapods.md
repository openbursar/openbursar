---
slug: "pikapods"
title: "Run OpenBursar on PikaPods"
time: "About 5 minutes"
cost: "About $2.00 to $2.35 a month (always-on; $5 free welcome credit)"
needs: "A PikaPods account, a password manager, a device with a passkey"
outcome: "Your own site on PikaPods' servers, claimed with a passkey and ready for any AI assistant"
picker: true
time_checked: false  # estimate; time it on a clean PikaPods account before publishing
---

# Run OpenBursar on PikaPods

PikaPods runs OpenBursar as a managed, always-on container on your own PikaPods account, with automatic HTTPS, automatic updates and optional nightly S3 backups. You get a public address that works with web, mobile and terminal AI assistants, without managing a server.

<!-- TODO(don): uncomment if signing the PikaPods Green Heart revenue-share agreement:
OpenBursar receives a share of what you pay PikaPods.
-->

## What you need first

- A [PikaPods account](https://www.pikapods.com). New accounts include **$5.00 in free welcome credit** with no credit card required. An always-on OpenBursar pod (`0.25 CPU`, `0.25–0.5 GB RAM`, `5 GB` storage) costs **about $2.00 to $2.35 a month**, billed hourly from prepaid credit with no bandwidth charges.
- A password manager, for your `OWNER_PASSPHRASE`.
- A phone or computer that can hold a passkey (Face ID, Touch ID, Windows Hello, or a password manager that stores passkeys).

## 1. Start your pod

<!-- TODO(release): replace placeholder with the live https://www.pikapods.com/apps/openbursar URL once PikaPods approves the listing. -->

1. Open OpenBursar in the PikaPods app catalog and click **Run Your Own** *(catalog link added when the PikaPods listing is live)*.
2. Choose a pod name and region. Keep the default resources (`0.25 CPU`, `0.25–0.5 GB RAM`, `5 GB` storage — picking `0.5 GB RAM` at about $2.35 a month gives extra headroom during a first 24-month Plaid sync), then click **Add Pod**.
3. Wait a minute for the pod to start. PikaPods configures it for you:
   - runs the official non-root OpenBursar image (`ghcr.io/openbursar/openbursar`) with `/data` mounted for your SQLite database (`/data/openbursar.db`),
   - generates a random `OWNER_PASSPHRASE` once at creation and preserves it across restarts and updates,
   - sets `BASE_URL` automatically to your pod's HTTPS address (`https://<slug>.pikapod.net`, or your custom domain if you add one) and leaves automatic daily background sync on (`OB_SYNC=on`).

> **Want your own domain?** Configure it in **Edit Pod Settings → Domain** (one custom domain per pod, free SSL) *before* creating your passkey in step 2. Passkeys and Plaid webhooks are tied to the site's address, so switching later means resetting your owner passkey and reconnecting your AI assistants.

**What you should see now:** a running pod with a public HTTPS address such as `https://<slug>.pikapod.net`.

## 2. Save your passphrase and claim the site

1. In PikaPods, open **Edit Pod Settings → Env Vars** on your OpenBursar pod.
2. Copy **`OWNER_PASSPHRASE`** and save it in your password manager right away. It is both your one-time setup code and the root of the key that encrypts your bank credentials. PikaPods' S3 backups do not back up Env Vars, so losing this passphrase means reconnecting your banks.
3. Open your pod's `https://` address. Because nobody owns the site yet, it asks for your setup code.
4. Enter `OWNER_PASSPHRASE` and create a passkey when your browser asks.

After that, your passkey signs you in, and the setup code stops working. Wrong codes are limited to 5 tries every 15 minutes, so claim your site soon after starting the pod. You can add more passkeys in **Settings → Security**.

**What you should see now:** the Overview page with the setup checklist.

**Lost your passkey or changed domains?** Open **Edit Pod Settings → Env Vars**, set `RESET_OWNER` to any new random value, and save (which restarts the pod). Open your site straight away and claim it again with `OWNER_PASSPHRASE`. Your accounts, history and encrypted bank credentials stay intact; passkeys, dashboard sessions and connected AI apps are cleared, so approve each assistant again.

## 3. Choose a data source and connect an account

Follow the setup checklist to pick a data source:

- **Plaid (default):** banks, cards and brokerages in one, with up to 24 months of history. Sandbox works straight away; for real accounts, apply for Plaid's free Trial plan. See [Plaid: from Sandbox to Production](plaid.md).
- **SimpleFIN + SnapTrade:** no approval needed. See [SimpleFIN](simplefin.md) for banks and cards and [SnapTrade (investments)](snaptrade.md) for brokerages.
- **Demo data:** try everything with 13 months of fictional household data, and remove it in Settings whenever you like.

You can also bring in CSV exports from a bank, Mint, YNAB or Quicken anytime from **Import** (or **Settings → Data sources**); see [Importing CSV files](csv-import.md).

## 4. Connect your AI assistant

Because your pod has a public HTTPS address, it works with web, mobile and terminal assistants — Claude Duet, dots in ChatGPT, Muse, Claude, ChatGPT, Claude Code, Gemini CLI and other MCP clients.

See [Connect your AI assistant](connect-your-assistant.md) for step-by-step setup.

> **Using PikaPods' IP Firewall?** Leave it off if you connect a web or mobile assistant or use Plaid webhooks, since those connect from cloud addresses. Terminal agents on your own computer work with **Add My IP**.

## Updates and backups

- **Updates:** PikaPods rolls out stable OpenBursar releases automatically after at least 48 hours and staging checks (typically within a week), sends 1 week's email notice before breaking changes, and applies urgent security fixes within hours. You can also turn on update emails under **Edit Pod Settings → Basics → Notify me of updates**.
- **Backups:** Turn on PikaPods' automated nightly S3 backups (Restic, compatible with S3, Backblaze B2 and Cloudflare R2). PikaPods pauses your pod briefly with `SIGTERM` between midnight and 6 AM in your timezone so OpenBursar flushes SQLite WAL cleanly before snapshotting `/data`. Because `OWNER_PASSPHRASE` is never stored in `/data/openbursar.db`, backups do not expose plaintext bank tokens — keep `OWNER_PASSPHRASE` in your password manager to restore. Before copying files manually over SFTP, click **More → Pause Pod** so SQLite flushes to disk first.

## Where your data lives

Your database sits on PikaPods' servers in your own PikaPods account (`/data/openbursar.db`). Provider credentials are encrypted with AES-256-GCM using a key derived from `OWNER_PASSPHRASE`, which lives only in your pod's Env Vars and is never written to the database. Nothing is sent to the OpenBursar project. See [Security model](security.md).

## If something goes wrong

- **Sign-in fails with a `403` origin error or passkey won't register.** Open **Edit Pod Settings → Env Vars** and check that `BASE_URL` matches your pod's exact `https://` address (or custom domain) with no trailing path. If you switched to a custom domain after claiming, set `RESET_OWNER` to a new value, save, and claim again.
- **A web assistant or Plaid webhooks can't reach your pod.** Check whether PikaPods' IP Firewall is enabled — turn it off so cloud assistants and Plaid can reach `/api/mcp` and `/api/webhooks/plaid`.
- **Custom domain behind Cloudflare proxy fails SSL renewal.** Set Cloudflare SSL/TLS to **Full (strict)** and add a WAF skip rule for `/.well-known/*` so PikaPods' certificate renewals succeed.
