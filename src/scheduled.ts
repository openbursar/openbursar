// TODO(merge with work/cf-foundation): the sync core provides `runScheduledSync(env, ctx)` in lib/sync.ts.
// When it exists, delete this file and in src/worker.ts import it from "../lib/sync" instead.
export async function runScheduledSync(_env: unknown, _ctx: unknown): Promise<void> {
  console.log("scheduled(): runScheduledSync stub (lib/sync.ts does not provide it yet)");
}
