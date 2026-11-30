// Minimal structural types for the Cloudflare bindings the auth code uses. They are declared here (instead of
// pulling in @cloudflare/workers-types globals) so this code type-checks next to the DOM lib the Next app uses.
export interface D1Result<T = unknown> { results: T[]; meta: { changes?: number; [k: string]: unknown } }
export interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
}
export interface D1Like {
  prepare(sql: string): D1Statement;
  batch(statements: D1Statement[]): Promise<D1Result[]>;
}
export interface CtxLike { waitUntil(p: Promise<unknown>): void; passThroughOnException?(): void }

/** Bindings and secrets the auth layer reads. */
export interface AuthEnv {
  DB: D1Like;
  /** The single deploy-time secret. It is the setup code, and the HMAC session key is derived from it (HKDF, info "session"). */
  OWNER_PASSPHRASE?: string;
  /** Recovery: set it to a value never used before and the owner and all passkeys are wiped on the next request. */
  RESET_OWNER?: string;
  /** Optional static bearer for scripts (same behaviour as before the port). */
  MCP_TOKEN?: string;
}
