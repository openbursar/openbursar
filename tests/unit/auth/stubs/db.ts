// Test stub for lib/db (the real one belongs to the data layer). Just enough for lib/mcp.ts to load and answer.
export async function readonlyQuery(sql: string) {
  if (/^\s*select\s+1\b/i.test(sql)) return { rows: [{ one: 1 }], truncated: false };
  throw new Error("stub readonlyQuery: only `select 1` is supported in auth tests");
}
export const db = () => { throw new Error("db() must not be used by lib/mcp.ts any more"); };
