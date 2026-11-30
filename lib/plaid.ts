import { Configuration, PlaidApi, PlaidEnvironments } from "plaid/legacy";
import { env } from "./env";

let client: PlaidApi | undefined;

export function plaid(): PlaidApi {
  client ??= new PlaidApi(
    new Configuration({
      basePath: PlaidEnvironments[env.plaidEnv],
      baseOptions: { headers: { "PLAID-CLIENT-ID": env.plaidClientId, "PLAID-SECRET": env.plaidSecret } },
    }),
  );
  return client;
}

/** Pull the Plaid error code out of an axios error, if any. */
export function plaidErrorCode(e: unknown): string | undefined {
  return (e as { response?: { data?: { error_code?: string } } })?.response?.data?.error_code;
}

export function plaidErrorMessage(e: unknown): string {
  const d = (e as { response?: { data?: { error_code?: string; error_message?: string } } })?.response?.data;
  return d ? `${d.error_code}: ${d.error_message}` : String((e as Error)?.message ?? e);
}
