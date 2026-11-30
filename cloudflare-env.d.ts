// Bindings of the Worker (see wrangler.jsonc). Narrows OpenNext's CloudflareEnv to the app's Env (lib/db.ts).
import type { Env } from "./lib/db";

declare global {
  interface CloudflareEnv extends Env {}
}
export {};
