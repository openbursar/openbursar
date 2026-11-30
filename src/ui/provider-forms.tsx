// Server-rendered pieces that come from provider data: connect forms and display names. Server only (it imports the
// provider list); the interactive form is the ConnectForm island, which gets plain JSON props.
import { PROVIDERS, type Provider } from "@/lib/providers";
import { ConnectForm, type ConnectFormProps } from "../islands/connect-form";

/** The providers whose connect form core renders from `fields`. */
export const formProviders = (providers: readonly Provider<any>[] = PROVIDERS): Provider<any>[] => // eslint-disable-line @typescript-eslint/no-explicit-any
  providers.filter((p) => (p.connect.kind === "token" || p.connect.kind === "redirect") && !!p.fields?.length);

/** Island props for one provider, or null when it has no generated form. */
export function connectFormProps(p: Provider<any>): ConnectFormProps | null { // eslint-disable-line @typescript-eslint/no-explicit-any
  if ((p.connect.kind !== "token" && p.connect.kind !== "redirect") || !p.fields?.length) return null;
  return { provider: p.id, name: p.name, kind: p.connect.kind, fields: p.fields.map((f) => ({ ...f })) };
}

/** The connect form for a provider (by object or id). Renders nothing when the provider declares no `fields`. */
export function ProviderConnectForm({ provider }: { provider: Provider<any> | string }) { // eslint-disable-line @typescript-eslint/no-explicit-any
  const p = typeof provider === "string" ? PROVIDERS.find((x) => x.id === provider) : provider;
  const props = p ? connectFormProps(p) : null;
  return props ? <ConnectForm {...props} /> : null;
}

/** Display name of a provider id (as shown in lists); falls back to the id. */
export const providerName = (id: string): string => PROVIDERS.find((p) => p.id === id)?.name ?? id;
