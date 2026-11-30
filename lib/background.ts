// Run work after the response is sent. `ctx` is the request's execution context (Workers: ctx.waitUntil; the Hono
// context's `executionCtx`); where there is none (Node) the promise is simply left running.
export type WaitUntil = { waitUntil(p: Promise<unknown>): void };

export function runInBackground(ctx: WaitUntil | undefined, work: Promise<unknown> | (() => Promise<unknown>)) {
  const p = typeof work === "function" ? work() : work;
  const guarded = p.catch((e) => console.error("background task failed", e));
  try {
    ctx?.waitUntil(guarded);
  } catch { /* no execution context: the promise simply runs */ }
}
