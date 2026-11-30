// PLACEHOLDER session check for dashboard pages, server actions and owner-only API routes. The auth port (passkeys)
// should re-export or replace this: keep `getOwner(): Promise<Owner | null>` (null = not signed in) and
// `ownerExists()`. Until then only an explicit local-dev opt-in (DEV_AUTH_BYPASS=1 in .dev.vars) passes.
import { envVar } from "./env";
import { first, sql } from "./db";

export type Owner = { id: string; email?: string | null };

export async function getOwner(): Promise<Owner | null> {
  return envVar("DEV_AUTH_BYPASS") === "1" ? { id: "dev-owner" } : null;
}

/** Has anyone claimed this instance (a row in fin_owner)? */
export async function ownerExists(): Promise<boolean> {
  try {
    return !!(await first(sql`select 1 as x from fin_owner limit 1`));
  } catch {
    return false;
  }
}
