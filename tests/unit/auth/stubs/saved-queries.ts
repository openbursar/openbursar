export type QueryParam = { name: string; type: "text" | "number" | "date"; required: boolean; default: string | number | null; description?: string };
export async function listSavedQueries() {
  return [{ id: "1", slug: "coffee", title: "Coffee spend", description: "d", sql: "select 1", params: [] as QueryParam[], expose_as_tool: true, show_on_dashboard: false }];
}
export async function runSavedQuery() { return { rows: [{ n: 1 }], truncated: false }; }
