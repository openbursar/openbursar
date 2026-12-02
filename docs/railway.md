---
slug: "railway"
title: "Run OpenBursar on Railway"
time: "About 5 minutes"
cost: "$5 a month on Railway's Hobby plan, which includes $5 of usage"
needs: "A Railway account, a password manager, a device with a passkey"
outcome: "Your own site on Railway's servers, claimed with a passkey and ready for any AI assistant"
picker: true
time_checked: false  # estimate; time it on a clean Railway account before publishing
---

# Run OpenBursar on Railway

Railway runs OpenBursar's Docker image on your own Railway account, with automatic HTTPS and a persistent volume for your database. You get a public address that works with web, mobile and terminal AI assistants, without managing a server.

<!-- TODO(don): uncomment if publishing to the public Railway Marketplace (kickback program):
OpenBursar receives a share of what you pay Railway when you deploy from this template.
-->

## What you need first

- A [Railway account](https://railway.com) on the **Hobby plan ($5 a month)**. Hobby includes $5 of monthly usage credit, which covers a single-owner OpenBursar container (typically about $1.70–$2.95 a month in metered usage) and keeps your site always-on for daily bank syncs, Plaid webhooks and instant assistant replies. Railway's $0 Free plan sleeps after 5–10 minutes of inactivity (pausing background syncs and risking a cold-wake `502` error), and unverified Limited Trial accounts restrict outbound network calls until you verify with GitHub at `railway.com/verify` or upgrade to Hobby.
- A password manager, for your `OWNER_PASSPHRASE`.
- A phone or computer that can hold a passkey (Face ID, Touch ID, Windows Hello, or a password manager that stores passkeys).

## 1. Deploy from the template

<!-- TODO(release): replace placeholder with the published https://railway.com/deploy/<slug> URL once v0.1.0 is live and the Railway template is published. -->

1. Open the OpenBursar template on Railway and click **Deploy Now** *(template link added when v0.1.0 is published)*.
2. Wait for the deploy to finish. The template configures everything automatically:
   - pulls the public container image `ghcr.io/openbursar/openbursar:stable` (no GitHub fork or build step),
   - attaches a persistent volume mounted at `/data` (up to 5 GB on Hobby) for your SQLite database (`/data/openbursar.db`), with `RAILWAY_RUN_UID=0` so Node can write to Railway's root-owned volume,
   - sets `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=15` so redeploys finish in-flight syncs and close SQLite WAL cleanly before stopping,
   - generates a 32-character `OWNER_PASSPHRASE` (left unsealed so you can copy it once) and sets `BASE_URL=https://${{RAILWAY_PUBLIC_DOMAIN}}` to your public HTTPS address,
   - configures `/healthz` as the startup healthcheck and leaves automatic daily background sync on (`OB_SYNC=on`).

> **Want your own domain?** Attach it in Railway (**Service Settings → Networking → Custom Domain**, up to 2 on Hobby) and update `BASE_URL` to `https://<your-domain>` *before* creating your passkey in step 2. Passkeys and Plaid webhooks are tied to the site's address, so moving later means resetting your owner passkey and reconnecting your AI assistants.

**What you should see now:** a healthy deployment and a public HTTPS address such as `https://<your-service>.up.railway.app`.

## 2. Save your passphrase and claim the site

1. In the Railway dashboard, open your OpenBursar service and switch to the **Variables** tab.
2. Copy **`OWNER_PASSPHRASE`** and save it in your password manager right away. It is both your one-time setup code and the root of the key that encrypts your bank credentials — if you lose it, you will have to reconnect your banks.
3. Open your site's `https://` address. Because nobody owns the site yet, it asks for your setup code.
4. Enter `OWNER_PASSPHRASE` and create a passkey when your browser asks.

After that, your passkey signs you in, and the setup code stops working. Wrong codes are limited to 5 tries every 15 minutes, so claim your site soon after deploying. You can add more passkeys in **Settings → Security**.

**What you should see now:** the Overview page with the setup checklist.

**Lost your passkey or changed domains?** In the Railway **Variables** tab, set `RESET_OWNER` to any new random value and redeploy. Open your site straight away and claim it again with `OWNER_PASSPHRASE`. Your accounts, history and encrypted bank credentials stay intact; passkeys, dashboard sessions and connected AI apps are cleared, so approve each assistant again.

## 3. Choose a data source and connect an account

Follow the setup checklist to pick a data source:

- **Plaid (default):** banks, cards and brokerages in one, with up to 24 months of history. Sandbox works straight away; for real accounts, apply for Plaid's free Trial plan. See [Plaid: from Sandbox to Production](plaid.md).
- **SimpleFIN + SnapTrade:** no approval needed. See [SimpleFIN](simplefin.md) for banks and cards and [SnapTrade (investments)](snaptrade.md) for brokerages.
- **Demo data:** try everything with 13 months of fictional household data, and remove it in Settings whenever you like.

You can also bring in CSV exports from a bank, Mint, YNAB or Quicken anytime from **Import** (or **Settings → Data sources**); see [Importing CSV files](csv-import.md).

## 4. Connect your AI assistant

Because your Railway site has a public HTTPS address, it works with web, mobile and terminal assistants — Claude Duet, dots in ChatGPT, Muse, Claude, ChatGPT, Claude Code, Gemini CLI and other MCP clients.

See [Connect your AI assistant](connect-your-assistant.md) for step-by-step setup.

## Updates and backups

- **Updates:** Automatic image updates are off by default. To opt in, open **Service Settings → Source → Configure Auto Updates** and turn on **Image Auto Updates** for `ghcr.io/openbursar/openbursar:stable` in your preferred maintenance window (or click **Redeploy** whenever a new release is announced). Automatic pre-update volume snapshots are only included on Railway's Pro plan, so on Hobby turn on scheduled **Volume Backups** first. Because Railway allows only one active container per volume, expect a brief pause during redeploys while SQLite hands off cleanly.
- **Backups:** Turn on Railway **Volume Backups** (daily, weekly or monthly incremental snapshots, billed at $0.15/GB/month for changed blocks). You can also take a live WAL-safe copy inside the container with `node dist/server.mjs backup` and download it with `railway volume files download`. Keep `OWNER_PASSPHRASE` in your password manager — volume backups do not include environment variables.

## Where your data lives

Your database sits on Railway's servers in your own Railway account (`/data/openbursar.db`). Provider credentials are encrypted with AES-256-GCM using a key derived from `OWNER_PASSPHRASE`, which lives only in your Railway Variables and is never written to the database. Nothing is sent to the OpenBursar project. See [Security model](security.md).

## If something goes wrong

- **Plaid calls fail on a Railway Trial account.** Unverified Limited Trial accounts restrict outbound networking. Verify with GitHub at `railway.com/verify` or move to Hobby ($5 a month).
- **Passkey sign-in fails after switching to a custom domain.** Confirm `BASE_URL` in **Variables** matches `https://<your-domain>` with no trailing path, then set `RESET_OWNER` to a new value, redeploy, and claim the site again.
- **Container exits with `EACCES` on `/data`.** Make sure `RAILWAY_RUN_UID=0` is set in **Variables** and redeploy.
- **First request after idle returns `502`.** Check that App Sleeping is off (Railway's Free plan sleeps idle services; Hobby keeps your site always-on).
