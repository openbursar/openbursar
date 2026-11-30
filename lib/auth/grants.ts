// Settings -> AI access: the MCP clients the owner has approved, using the OAuth provider's grant APIs.
import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { getMcpUse, ownerId } from "./store";
import type { AuthEnv } from "./types";

export type GrantRow = { id: string; clientId: string; clientName: string; redirectHost: string | null; createdAt: number; lastUsedAt: string | null };
type Env = AuthEnv & { OAUTH_PROVIDER?: OAuthHelpers };

export async function listGrants(env: Env): Promise<GrantRow[]> {
  const oauth = env.OAUTH_PROVIDER;
  const owner = await ownerId(env.DB);
  if (!oauth || !owner) return [];
  const [grants, use] = await Promise.all([oauth.listUserGrants(owner, { limit: 100 }), getMcpUse(env.DB)]);
  const names = new Map<string, string | undefined>();
  const rows: GrantRow[] = [];
  for (const g of grants.items) {
    if (!names.has(g.clientId)) names.set(g.clientId, (await oauth.lookupClient(g.clientId).catch(() => null))?.clientName);
    let host: string | null = null;
    try { host = g.redirectUri ? new URL(g.redirectUri).hostname : null; } catch { /* keep null */ }
    rows.push({
      id: g.id, clientId: g.clientId, clientName: names.get(g.clientId) || g.metadata?.clientName || "An MCP client",
      redirectHost: host, createdAt: g.createdAt, lastUsedAt: use.byGrant[g.id] ?? null,
    });
  }
  return rows.sort((a, b) => b.createdAt - a.createdAt);
}

/** Revokes a grant: its refresh token and every access token stop working. */
export async function revokeGrant(env: Env, grantId: string): Promise<void> {
  const owner = await ownerId(env.DB);
  if (!env.OAUTH_PROVIDER || !owner) throw new Error("Not available");
  await env.OAUTH_PROVIDER.revokeGrant(grantId, owner);
}
