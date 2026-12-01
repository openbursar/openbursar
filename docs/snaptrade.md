---
slug: "snaptrade"
title: "SnapTrade (investments)"
time: "About 10 minutes"
cost: "SnapTrade Personal is free"
needs: "A SnapTrade Personal account with two-factor authentication"
outcome: "Brokerage holdings and activity syncing daily"
time_checked: false  # estimate; time it on a clean account before publishing
---

# SnapTrade (investments)

[SnapTrade](https://snaptrade.com/personal) connects to brokerages (Fidelity, Schwab, Robinhood, Interactive Brokers, Vanguard, Wealthsimple and many more; see their [supported brokerages](https://support.snaptrade.com/brokerages)) and exposes accounts, positions and activity through one API. OpenBursar uses it to get **investment accounts, holdings and investment activity** without needing Plaid approval. It pairs with [SimpleFIN](simplefin.md), which covers bank accounts and cards: SimpleFIN for banks, SnapTrade for brokerages.

## Cost and limits

- A **SnapTrade Personal** account is free ("currently completely free" per SnapTrade's docs), with no credit card, for your own accounts only. Up to **20 brokerage connections**.
- Request limits: 250 requests/minute per API key, and (for Personal keys) 10 requests/minute per account on the account-data endpoints. OpenBursar makes about three requests per account per sync, so a daily sync is far below this. Pressing **Sync now** repeatedly can hit it; OpenBursar then reports a plain "rate limit reached" error and tries again on the next sync.
- Terms can change. If SnapTrade ever charges for Personal use, this page and the Settings text should be updated.

## Get connected

1. Create a Personal account at [snaptrade.com/personal](https://snaptrade.com/personal) and sign in to the SnapTrade dashboard. Turn on two-factor authentication (SnapTrade requires it before it shows API keys).
2. **Link your brokerages in the SnapTrade dashboard** (the Connections / connection portal). This step happens on SnapTrade's side; OpenBursar does not link brokerages for you. You can add more later; they appear on the next sync.
3. On the dashboard's **API Key** page, create a Personal API key. Copy the **Client ID** and the **Consumer key**.
4. In OpenBursar open **Settings → Data sources → SnapTrade (investments)**, paste both values and press **Connect SnapTrade**. OpenBursar checks them with a real request, stores them encrypted, and starts the first sync.

The Consumer key grants access to your SnapTrade account, so treat it like a password and don't share it with other apps.

## What is synced

- **Accounts:** each investment account, as type `investment`, with its balance set to SnapTrade's total value for the account and its currency. Paper-trading and closed accounts are skipped. SnapTrade also returns non-investment accounts (deposit, line of credit, mortgage, annuity) for some brokerages; those are **not** synced.
- **Holdings and securities:** every position with ticker, type (stock → equity, ETF, mutual fund, bond → fixed income, crypto → cryptocurrency, options/futures → derivative, else other), quantity, price, value and cost basis. SnapTrade reports cost basis per unit; OpenBursar stores the total (per unit × quantity, and × 100 for option contracts). Positions are snapshotted daily, which builds the portfolio history from the day you connect.
- **Cash:** the account's cash balance is stored as a cash position (`CUR:USD` and so on), so allocation adds up to the account total. Money market funds that SnapTrade lists both as a position and inside cash are counted once.
- **Investment activity:** buys, sells, dividends, interest, fees, contributions, withdrawals, transfers and other events, with quantity, price and fees. Signs follow OpenBursar's convention, which SnapTrade already uses: **negative = cash out of the account** (a buy), positive = cash in (a sell, dividend, contribution).
- No bank-style transactions, and no recurring-payment detection.

## How it behaves

- **History:** on the first sync OpenBursar asks for **all** activity SnapTrade has cached for each account. How far back that goes depends on the brokerage (SnapTrade says "often years, sometimes since inception"; some brokerages give only months). Later syncs fetch from the last successful sync minus 7 days, so late-arriving activity is picked up without duplicates. A new account connected later gets its full history on its first sync.
- **Freshness:** SnapTrade caches data. Activity is updated once a day and is delayed by about a day; holdings and balances are refreshed daily on the free plan too (some plans refresh in real time). A holding bought today may not show until tomorrow. OpenBursar does not call SnapTrade's paid "refresh" endpoint.
- **Rate limits:** see above.
- **Problems:** if SnapTrade rejects the API key, the connection shows "Sign-in required"; paste the credentials again in the same form (the same Client ID updates the existing connection rather than creating a second one). If a brokerage connection is disabled on SnapTrade's side (it needs you to log in again there), that account gets a warning, the connection shows "Sign-in required", and you fix it in the SnapTrade dashboard.
- **Warnings:** if the positions plus cash for an account differ noticeably from the total SnapTrade reports, the sync shows a warning (some holdings may be missing from the brokerage's feed).

## Limitations

- Securities have no company name in SnapTrade's position data, so the ticker is used as the name.
- Multi-currency accounts keep each position in its own currency; the account balance is the single total SnapTrade reports.
- No webhooks: data refreshes on the daily sync or when you press Sync now.
- Brokerage support, history depth and data quality are SnapTrade's and each brokerage's; check SnapTrade's [institution guide](https://support.snaptrade.com/brokerages).

## Disconnecting

Removing the connection in OpenBursar stops syncing and deletes the stored credentials. It deliberately does **not** call SnapTrade: SnapTrade's only delete call removes your brokerage links from your SnapTrade account, which you may still want, and it has no call to revoke an API key. To fully cut access, **delete or rotate the API key** on the API Key page of the SnapTrade dashboard, and remove brokerage connections there if you no longer need them.
