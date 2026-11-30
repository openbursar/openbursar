# RentCast home values

Tracks what your properties are worth. Each address becomes an account (type `other`, subtype `real_estate`, USD) whose
balance is RentCast's latest value estimate, so it counts in net worth and builds a balance history. Data comes from
the [RentCast](https://www.rentcast.io) API; the free plan allows 50 requests a month.

## Install

1. Get an API key at app.rentcast.io (API section).
2. `cp -r examples/plugins/rentcast plugins/rentcast`, commit, push (Cloudflare redeploys; Docker: rebuild).
3. Settings > Data sources > **RentCast home values**: paste the key and one address per line (full address:
   street, city, state, zip; up to 10), Connect.

Remove: delete `plugins/rentcast/` (and disconnect the connection first if you want its accounts hidden).

## Budget and behavior

- Each property is fetched at most **once every 7 days**. Syncs in between (cron, "Sync now", the `refresh` tool) make
  **no HTTP call** and re-report the stored estimate, so the balance history still gets a point each sync.
- `refresh` does not force a fetch (it would burn quota). To force fresh estimates, **reconnect** with the same key
  and addresses: that clears the weekly marker for the listed addresses.
- The key is **validated on the first sync**, not when you press Connect (a check would cost a request). A wrong key
  shows as "needs re-authentication" on the connection; reconnect with the right one.
- 401 -> needs re-authentication. 429 -> an error saying the monthly RentCast quota is used; values stay as last
  estimated and the next successful sync recovers. Unknown address (404) -> an error naming the address.
- Optional rent estimate: set the plugin setting `include_rent` to `yes` (environment variable
  `OB_PLUGIN_RENTCAST_INCLUDE_RENT=yes`). Costs one more request per property per week. Off by default.

## What is stored

In owner data (`agent_data`, namespace `x_rentcast`): `estimate:<address>` = JSON with value, low, high, comparables
count, as-of date (and rent, rent range when enabled), and `last_sync:<address>` = when it was last fetched. The API
key lives only in the encrypted connection secret.

## Tool

`x_rentcast_property` (optional `address`): the stored estimate(s): value, low/high range, comparables count, as-of.
It reads stored data and makes no request.

## API fields used (checked against developers.rentcast.io)

- `GET https://api.rentcast.io/v1/avm/value?address=...`, header `X-Api-Key`: `price`, `priceRangeLow`,
  `priceRangeHigh`, `comparables[]` (confirmed; the docs list only 200 and 401 responses).
- `GET https://api.rentcast.io/v1/avm/rent/long-term?address=...`: `rent`, `rentRangeLow`, `rentRangeHigh`
  (confirmed).
- 429 on quota is the usual convention but is not listed in the docs; the plugin treats it as the quota error.
