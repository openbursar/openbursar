---
slug: "simplefin"
title: "SimpleFIN"
time: "About 10 minutes"
cost: "About $15/year, paid to SimpleFIN"
needs: "A SimpleFIN Bridge account"
outcome: "Bank and card transactions syncing daily, about 90 days back"
time_checked: false  # estimate; time it on a clean account before publishing
---

# SimpleFIN

SimpleFIN is a small open protocol for sharing read-only bank data. The [SimpleFIN Bridge](https://beta-bridge.simplefin.org) is the service that logs in to your banks and speaks that protocol. OpenBursar uses it as a data source that needs no developer account and no approval, which makes it the quickest way to get real transactions flowing. (For investments, pair it with SnapTrade.)

## Cost

The Bridge charges about **$15/year**, paid to SimpleFIN (check the Bridge for current pricing). OpenBursar adds nothing. There is no free tier for real accounts; the built-in demo data is free.

## Get connected

1. Create an account at [beta-bridge.simplefin.org](https://beta-bridge.simplefin.org) and link your banks there.
2. In the Bridge, create a new app connection. It shows a **setup token**, a long string of letters and numbers.
3. In OpenBursar, open **Settings → Data sources → SimpleFIN**, paste the token and press **Connect SimpleFIN**.

A token works once. OpenBursar swaps it for an access URL, stores that URL encrypted, and starts the first sync. If the Bridge says a token was "already claimed" and you didn't claim it, disable it on the Bridge and make a new one, because someone else may have it.

## How it behaves

- **History:** about 90 days. The Bridge caps every request at 90 days, so the first sync asks for the last 89 days and can't go further back. Anything older has to come from a CSV import. Transactions you keep syncing build up from there.
- **Syncing:** each sync re-reads the last week, so late-posting items are caught. Pending transactions are included and are replaced when they post.
- **Signs:** money out is negative, money in is positive, the same as every other source.
- **Categories:** SimpleFIN doesn't send any, so transactions arrive uncategorized. Use rules to categorize them.
- **Account types:** SimpleFIN doesn't say whether an account is checking, a card or a loan, so OpenBursar guesses from the name: names containing "card", "Visa", "Mastercard" and similar mean credit; "mortgage" or "loan" mean loan; "IRA", "brokerage", "401k" and similar (or accounts that report holdings) mean investment; "checking", "savings", "debit" and "money market" mean depository. With no hint, a negative balance means credit and anything else is depository. Credit and loan balances are stored as the amount you owe. If an overdrawn account with an unusual name is mistaken for a card, hide it in Settings or rename it at the bank.
- **Rate limits:** the Bridge may limit how often it can be asked for data (the spec does not publish a number). OpenBursar syncs daily; avoid pressing Sync now repeatedly.

## Limitations

- Investment holdings only for some brokerages. When the Bridge includes a `holdings` array for an account (symbol, shares, market value, cost basis), OpenBursar imports it as positions and shows the account on the Investments page. This part of SimpleFIN is undocumented and varies by brokerage; accounts without it show a balance and cash transactions only. For brokerages that report none, [SnapTrade](snaptrade.md) is a free alternative.
- Account numbers (the last four digits) aren't provided.
- No webhooks, so data refreshes on the daily sync or when you press Sync now.
- A bank that needs you to sign in again (new password, MFA) is fixed on the Bridge, not in OpenBursar. OpenBursar shows "Sign-in required" and the Bridge's message.
- Reconnecting with a new token creates a new connection next to the old one. Remove the old one in Settings.

## Disconnecting

Removing the connection in OpenBursar stops syncing and deletes the stored access URL, but SimpleFIN has no way for OpenBursar to cancel it for you. **Also disable the app connection on the SimpleFIN Bridge** so the old URL stops working.
