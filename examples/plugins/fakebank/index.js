// A complete provider plugin with no imports: a pretend bank that needs an access token.
// It exists to show the shape (connect form from `fields`, secret stored encrypted, sync, disconnect) and to test it.
// Install: copy this folder to plugins/fakebank/ and redeploy (see plugins/README.md). Then Settings > Data sources
// shows "Fake Bank" with a token box; any token that is not "bad" connects.
export default {
  id: "fakebank", version: "0.1.0", apiVersion: 1,
  providers: [{
    id: "fakebank",                         // must not equal a built-in provider id (plaid, simplefin, csv, demo, snaptrade)
    name: "Fake Bank",
    description: "A pretend bank for trying provider plugins. Paste any access token.",
    capabilities: { transactions: true, holdings: false, webhooks: false },
    connect: { kind: "token" },
    fields: [{ key: "access_token", label: "Access token", secret: true, required: true, help: "Anything except \"bad\"." }],

    // `values` are the form fields, trimmed. What sync needs later goes in `secret` (encrypted by core).
    async complete(ctx, values) {
      const token = String(values.access_token ?? "");
      if (token === "bad") throw Object.assign(new Error("Fake Bank rejected that token."), { code: "BAD_TOKEN" });
      return { externalId: "fakebank-" + token.slice(0, 6), institution: "Fake Bank", secret: token };
    },

    // `conn.secret` is the decrypted secret; ctx.data / ctx.log / ctx.config come from the plugin ctx.
    async sync(ctx, conn) {
      const n = Number(await ctx.data.get("syncs") ?? 0) + 1;
      await ctx.data.set("syncs", n);
      return {
        accounts: [{ externalId: "fb-checking", name: "Fake Checking", type: "depository", subtype: "checking", currency: "USD", current: 1000 + n, available: 1000 + n }],
        transactions: { upsert: [{ externalId: "fb-tx-1", accountExternalId: "fb-checking", date: ctx.today, amount: -4.5, description: "Fake Coffee", merchant: "Fake Coffee" }] },
        cursor: { n },
      };
    },

    async disconnect(ctx) { await ctx.data.set("disconnected", ctx.today); },
  }],
};
