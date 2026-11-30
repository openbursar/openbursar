// `ctx.waitUntil` for targets without an execution context (Node): tracked promises, awaited on shutdown.
export interface WaitUntilTracker {
  /** Pass as the `ctx` of a request. */
  ctx: { waitUntil(p: Promise<unknown>): void; passThroughOnException(): void };
  /** Number of tasks still running. */
  readonly pending: number;
  /** Resolves when every tracked task (including ones added while draining) has settled, or after `timeoutMs`. */
  drain(timeoutMs?: number): Promise<void>;
}

export function createWaitUntil(onError: (e: unknown) => void = (e) => console.error("background task failed:", e)): WaitUntilTracker {
  const tasks = new Set<Promise<unknown>>();
  const ctx = {
    waitUntil(p: Promise<unknown>) {
      const t: Promise<unknown> = Promise.resolve(p).catch(onError).finally(() => tasks.delete(t));
      tasks.add(t);
    },
    passThroughOnException() { /* no-op */ },
  };
  return {
    ctx,
    get pending() { return tasks.size; },
    async drain(timeoutMs = 30_000) {
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<void>((r) => { timer = setTimeout(r, timeoutMs); });
      try {
        await Promise.race([(async () => { while (tasks.size) await Promise.allSettled([...tasks]); })(), timeout]);
      } finally { clearTimeout(timer); }
    },
  };
}
