declare global {
  interface CloudflareEnv {
    DB: D1Database;
    OAUTH_KV: KVNamespace;
    OWNER_PASSWORD?: string;
    ASSETS: Fetcher;
  }
}
export {};
