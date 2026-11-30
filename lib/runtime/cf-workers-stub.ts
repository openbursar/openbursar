// Stand-in for the `cloudflare:workers` module on Node. @cloudflare/workers-oauth-provider starts with
// `import { WorkerEntrypoint } from "cloudflare:workers"`; scripts/build-server.mjs aliases that specifier here.
// The provider only extends the class for its optional entrypoint helpers, which the app does not use.
export class WorkerEntrypoint {}
