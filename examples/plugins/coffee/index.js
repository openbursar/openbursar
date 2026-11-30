// A complete plugin with no imports: one read-only tool over the owner's transactions.
// Install: copy this folder to plugins/coffee/ and redeploy (see plugins/README.md).
export default {
  id: "coffee", version: "0.1.0", apiVersion: 1,
  tools: [{
    name: "habit", title: "Coffee habit", description: "Coffee spending per week for the last N weeks.",
    params: [{ name: "weeks", type: "number", required: false, default: 8 }],
    run: ({ weeks }, ctx) => ctx.query(
      "select strftime('%Y-%W', date) as week, round(-sum(amount), 2) as spent from agent_transactions " +
      "where merchant like '%coffee%' and date >= date($1, '-' || $2 || ' days') group by 1 order by 1",
      [ctx.today, Number(weeks) * 7]),
  }],
};
