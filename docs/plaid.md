# Plaid: Sandbox to Production

- **Sandbox** is free and uses fake institutions. Use it to check that the deployment works.
- **Production** connects real accounts. In the Plaid dashboard, request Production access and enable **Transactions** and **Investments**. Plaid reviews the request. For a personal or household tool, describe it as such.
- Some banks (e.g. Chase, Schwab, Capital One) use OAuth. Plaid may ask you to finish its institution-registration steps, and some need `PLAID_REDIRECT_URI` (e.g. `https://<your-app>/settings`) registered under **Developers → API → Allowed redirect URIs**.
- When you switch, set `PLAID_ENV=production` and replace `PLAID_SECRET` with your Production secret, then redeploy. Items created in Sandbox stop working; remove them in Settings.

## Cost

Plaid bills per connected item and month for Transactions, and separately for Investments. Check your plan's pricing. Open Ledger uses `/transactions/sync`, webhooks, one cached `/accounts/get` and `/investments/holdings/get` per day, and `/transactions/refresh` only when you or an agent call `refresh` (at most once every 5 minutes). It never calls `/accounts/balance/get`, which is billed per call.
