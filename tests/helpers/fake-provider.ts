// A scriptable provider for exercising lib/sync.ts (leases, failures, removals, disconnect).
import { PROVIDERS, type Provider, type SyncBatch } from "../../lib/providers";

export type Fake = {
  provider: Provider<unknown>;
  calls: { sync: number; disconnect: number };
  /** Next batches are produced by this function (default: one account, no transactions). */
  onSync: (call: number) => Promise<SyncBatch> | SyncBatch;
  onDisconnect: () => Promise<void> | void;
  /** Install in the registry (idempotent) and reset counters. */
  install(): Fake;
};

export const baseBatch = (over: Partial<SyncBatch> = {}): SyncBatch => ({
  accounts: [{ externalId: "a1", name: "Fake Checking", type: "depository", currency: "USD", current: 100, available: 100 }],
  cursor: { n: 1 },
  ...over,
});

export function makeFake(id = "fake"): Fake {
  const f: Fake = {
    calls: { sync: 0, disconnect: 0 },
    onSync: () => baseBatch(),
    onDisconnect: () => {},
    provider: {
      id,
      name: "Fake",
      description: "test provider",
      capabilities: { transactions: true, holdings: false, webhooks: false },
      connect: { kind: "none" },
      async complete() { return { externalId: `${id}-1`, institution: "Fake Bank" }; },
      async sync() { return f.onSync(++f.calls.sync); },
      async disconnect() { f.calls.disconnect++; await f.onDisconnect(); },
    },
    install() {
      f.calls.sync = 0; f.calls.disconnect = 0;
      f.onSync = () => baseBatch();
      f.onDisconnect = () => {};
      if (!PROVIDERS.includes(f.provider)) PROVIDERS.push(f.provider);
      return f;
    },
  };
  return f;
}

/** A promise you can resolve from the outside. */
export function deferred<T = void>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}
