// RentCast home values as accounts (https://developers.rentcast.io). No imports, no core edits: install by copying this
// folder to plugins/rentcast/ (see README.md). Each property address becomes an account (other / real_estate) whose
// balance is RentCast's latest value estimate; the balance history grows with each sync.
//
// Budget: the free plan allows 50 requests a month, so every property is fetched at most once every 7 days
// (`last_sync:<address>` in ctx.data); syncs in between make no HTTP call and re-use the stored estimate.
const BASE = "https://api.rentcast.io/v1";
const WEEK_MS = 7 * 86_400_000;
const MAX_ADDRESSES = 10;

const norm = (a) => String(a).trim().replace(/\s+/g, " ").toLowerCase().slice(0, 100);
const parseAddresses = (text) => [...new Set(String(text ?? "").split("\n").map((s) => s.trim().replace(/\s+/g, " ")).filter(Boolean))];

class RentCastError extends Error {
  constructor(message, extra = {}) { super(message); Object.assign(this, extra); }
}

async function get(path, address, apiKey) {
  const res = await fetch(`${BASE}${path}?address=${encodeURIComponent(address)}`, { headers: { "X-Api-Key": apiKey, accept: "application/json" } });
  if (res.status === 401 || res.status === 403) throw new RentCastError("RentCast rejected the API key. Reconnect with a valid key.", { needsReauth: true, code: "BAD_KEY" });
  if (res.status === 429) throw new RentCastError("Your monthly RentCast quota is used up (the free plan allows 50 requests a month). It resets next month; values stay as last estimated.", { code: "QUOTA" });
  if (res.status === 404) throw new RentCastError(`RentCast has no estimate for "${address}". Check the address (street, city, state, zip).`, { code: "NOT_FOUND" });
  if (!res.ok) throw new RentCastError(`RentCast returned HTTP ${res.status} for "${address}".`, { code: "HTTP_" + res.status });
  return res.json();
}

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const readJson = async (ctx, key) => { try { return JSON.parse((await ctx.data.get(key)) ?? "null"); } catch { return null; } };
const wantsRent = (ctx) => /^(1|true|yes|on)$/i.test((ctx.config.include_rent ?? "").trim());

export default {
  id: "rentcast", version: "0.1.0", apiVersion: 1,
  // Plugin-level setting (env OB_PLUGIN_RENTCAST_INCLUDE_RENT also works). Off by default: it doubles requests.
  fields: [{ key: "include_rent", type: "boolean", label: "Also fetch rent estimates", help: "Costs one more request per property per week. Off by default." }],

  providers: [{
    id: "rentcast",
    name: "RentCast home values",
    description: "Tracks the estimated value of properties you own with RentCast (free plan: 50 requests a month; each property is checked weekly).",
    capabilities: { transactions: false, holdings: false, webhooks: false },
    connect: { kind: "token" },
    fields: [
      { key: "api_key", label: "RentCast API key", secret: true, required: true, help: "From app.rentcast.io, API section. The key is checked on the first sync, not now, to save quota." },
      { key: "addresses", label: "Property addresses", multiline: true, required: true, help: `One per line, full address (street, city, state, zip). Up to ${MAX_ADDRESSES}.` },
    ],

    // No HTTP here: validating the key would spend a request. A wrong key shows up as "needs re-authentication" after
    // the first sync, which runs right after connecting. Reconnecting also forces a fresh estimate (clears the weekly
    // budget marker for the listed addresses).
    async complete(ctx, v) {
      const key = String(v.api_key ?? "").trim();
      const addresses = parseAddresses(v.addresses);
      if (!key) throw new RentCastError("Enter your RentCast API key.");
      if (!addresses.length) throw new RentCastError("Enter at least one property address.");
      if (addresses.length > MAX_ADDRESSES) throw new RentCastError(`At most ${MAX_ADDRESSES} addresses (the free plan allows 50 requests a month).`);
      for (const a of addresses) await ctx.data.set("last_sync:" + norm(a), null);
      return { externalId: "rentcast", institution: "RentCast", secret: JSON.stringify({ key, addresses }) };
    },

    async sync(ctx, conn) {
      const { key, addresses } = JSON.parse(conn.secret ?? "{}");
      if (!key || !Array.isArray(addresses)) throw new RentCastError("The RentCast connection has no saved key. Reconnect it.", { needsReauth: true });
      const now = Date.now();
      const rent = wantsRent(ctx);
      const accounts = [];
      const warnings = [];
      let calls = 0;
      for (const address of addresses) {
        const n = norm(address);
        let est = await readJson(ctx, "estimate:" + n);
        const last = Number(await ctx.data.get("last_sync:" + n)) || 0;
        const due = !last || now - last >= WEEK_MS || (rent && est && est.rent == null && !est.rent_checked);
        if (due) {
          calls++;
          const v = await get("/avm/value", address, key);
          const price = num(v.price);
          if (price == null) throw new RentCastError(`RentCast returned no value for "${address}".`);
          est = { address, price, low: num(v.priceRangeLow), high: num(v.priceRangeHigh), comps: Array.isArray(v.comparables) ? v.comparables.length : 0, as_of: ctx.today };
          if (rent) {
            calls++;
            const r = await get("/avm/rent/long-term", address, key);
            Object.assign(est, { rent: num(r.rent), rent_low: num(r.rentRangeLow), rent_high: num(r.rentRangeHigh), rent_checked: true });
          }
          await ctx.data.set("estimate:" + n, JSON.stringify(est));   // small summary only (4 KiB limit)
          await ctx.data.set("last_sync:" + n, now);
        }
        if (!est) { warnings.push(`No estimate yet for ${address}.`); continue; }
        accounts.push({ externalId: n, name: address, type: "other", subtype: "real_estate", currency: "USD", current: est.price, available: null });
      }
      ctx.log(`synced ${accounts.length} properties with ${calls} request(s)`);
      return { accounts, cursor: { at: now }, ...(warnings.length ? { warnings } : {}) };
    },
  }],

  tools: [{
    name: "property",
    title: "Property value estimates",
    description: "Latest stored RentCast estimate per property: value, low/high range, comparables count, as-of date (and rent if enabled). Reads stored data; makes no API request.",
    params: [{ name: "address", type: "text", required: false, description: "Full address as connected; omit for all properties" }],
    async run({ address }, ctx) {
      const rows = await ctx.query("select key, value, updated_at from agent_data where namespace = 'x_rentcast' and key like 'estimate:%' order by key");
      const out = [];
      for (const r of rows) {
        const addr = String(r.key).slice("estimate:".length);
        if (address && addr !== norm(address)) continue;
        let e; try { e = JSON.parse(String(r.value)); } catch { continue; }
        out.push({ address: e.address ?? addr, value: e.price, low: e.low, high: e.high, comparables: e.comps, as_of: e.as_of, ...(e.rent != null ? { rent: e.rent, rent_low: e.rent_low, rent_high: e.rent_high } : {}) });
      }
      if (address && !out.length) throw new Error(`No stored estimate for "${address}". It appears after the first sync.`);
      return out;
    },
  }],
};
