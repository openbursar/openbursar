
import { baseUrl, getSecret, localDate, prefs } from "../settings";
import { csvProvider } from "./csv";
import { demoProvider } from "./demo";
import { plaidProvider } from "./plaid";
import { simplefinProvider } from "./simplefin";
import { snaptradeProvider } from "./snaptrade";
import { ProviderError, type Ctx, type Provider, type SyncReason } from "./types";

// Register providers here. Extensions will be able to add to this list (see DESIGN.md).
export const PROVIDERS: Provider<any>[] = [plaidProvider, simplefinProvider, csvProvider, demoProvider, snaptradeProvider]; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Where a `redirect` provider's begin() sends the user back to (the owner must still be signed in). */
export const connectCallbackUrl = (origin: string, providerId: string) => `${origin.replace(/\/+$/, "")}/api/connect/${encodeURIComponent(providerId)}/callback`;

export function getProvider(id: string): Provider<unknown> {
  const p = PROVIDERS.find((x) => x.id === id);
  if (!p) throw new ProviderError(`Unknown provider "${id}"`);
  return p as Provider<unknown>;
}

/** Effective config: env vars override keys saved in the setup wizard. */
export async function providerConfig<C>(p: Provider<C>): Promise<{ config: C | undefined; source: "env" | "settings" | "none" }> {
  if (!p.configSchema) return { config: {} as C, source: "none" };
  const fromEnv = p.configFromEnv?.();
  if (fromEnv) return { config: fromEnv, source: "env" };
  const saved = await getSecret(`provider:${p.id}`);
  const parsed = saved ? p.configSchema.safeParse(saved) : undefined;
  return parsed?.success ? { config: parsed.data, source: "settings" } : { config: undefined, source: "none" };
}

export async function providerCtx<C>(p: Provider<C>, reason?: SyncReason): Promise<Ctx<C>> {
  const { config } = await providerConfig(p);
  if (p.configSchema && config === undefined) {
    throw new ProviderError(`${p.name} isn't set up yet. Add your keys on the Setup page.`, "NOT_CONFIGURED");
  }
  const { timezone } = await prefs();
  return { config: config as C, today: localDate(timezone), baseUrl: await baseUrl(), reason };
}

export * from "./types";
