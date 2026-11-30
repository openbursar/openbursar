// A killable read-only SQLite connection for agent SQL (query_sql). node:sqlite is synchronous: a heavy SELECT run on
// the main thread would freeze the whole server, and nothing could enforce the "5 s timeout" the tool promises. So the
// query runs in a separate worker with its own `readOnly: true` connection; on timeout the worker is killed and a
// fresh one starts lazily. Node entry points only.
//
// Deviation from "worker thread": worker_threads' terminate() cannot interrupt a statement that is running inside
// SQLite's native code (node:sqlite exposes no sqlite3_interrupt / progress handler), so the thread would keep
// burning CPU until the query finished. The worker is therefore a child process (IPC), which SIGKILL stops for real.
//
// The worker source is inline (`node -e`) so it travels inside the esbuild bundle (dist/server.mjs) with no second
// file to ship. It is plain CommonJS JavaScript.
import { spawn, type ChildProcess } from "node:child_process";

export class ReadonlyTimeout extends Error {
  constructor(ms: number) { super(`Query timed out after ${ms} ms and was cancelled. Narrow it (filters, a smaller date range, fewer joins).`); this.name = "ReadonlyTimeout"; }
}

const WORKER_SOURCE = `
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.env.OB_RO_PATH, { readOnly: true });
db.exec("PRAGMA busy_timeout = 5000");
const toParam = (v) => (v && v.__blob ? new Uint8Array(Buffer.from(v.__blob, "base64")) : v === undefined ? null : v);
const out = (v) => (v instanceof Uint8Array ? { __blob: Buffer.from(v).toString("base64") } : typeof v === "bigint" ? Number(v) : v);
process.on("message", ({ id, sql, params }) => {
  try {
    const st = db.prepare(sql);
    const p = params.map(toParam);
    let rows = [];
    if (st.columns().length > 0) rows = st.all(...p).map((r) => { const o = {}; for (const k of Object.keys(r)) o[k] = out(r[k]); return o; });
    else st.run(...p);
    process.send({ id, rows });
  } catch (e) {
    process.send({ id, error: e instanceof Error ? e.message : String(e) });
  }
});
process.on("disconnect", () => process.exit(0));
process.send({ ready: true });
`;

// Blobs cross the IPC channel (JSON) as base64 and come back as ArrayBuffer, like D1.
const toWire = (v: unknown) => (v instanceof ArrayBuffer ? { __blob: Buffer.from(v).toString("base64") } : ArrayBuffer.isView(v) ? { __blob: Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString("base64") } : v);
const fromWire = (r: Record<string, unknown>) => {
  const o: Record<string, unknown> = {};
  for (const k of Object.keys(r)) {
    const v = r[k] as { __blob?: string } | null;
    if (v && typeof v === "object" && typeof v.__blob === "string") { const b = Buffer.from(v.__blob, "base64"); o[k] = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); } else o[k] = v;
  }
  return o;
};

type Pending = { w: ChildProcess; resolve: (rows: unknown[]) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> };

export class ReadonlyWorker {
  private worker?: ChildProcess;
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private tail: Promise<unknown> = Promise.resolve();
  private closed = false;

  constructor(private path: string) {}

  /** Run one statement on the read-only connection. Rejects with ReadonlyTimeout (and restarts the worker) after timeoutMs. */
  query<T = Record<string, unknown>>(sql: string, params: unknown[] = [], timeoutMs = 5000): Promise<T[]> {
    // One statement at a time: a worker runs a single query, and the timeout clock starts when it is dispatched.
    const run = () => this.dispatch<T>(sql, params, timeoutMs);
    const p = this.tail.then(run, run);
    this.tail = p.catch(() => undefined);
    return p;
  }

  private start(): ChildProcess {
    const w = spawn(process.execPath, ["-e", WORKER_SOURCE], { stdio: ["ignore", "inherit", "inherit", "ipc"], env: { ...process.env, OB_RO_PATH: this.path } });
    w.on("message", (m: { id?: number; rows?: Record<string, unknown>[]; error?: string }) => {
      if (m.id === undefined) return;
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.error !== undefined) p.reject(new Error(m.error));
      else p.resolve((m.rows ?? []).map(fromWire));
    });
    const dead = (err: Error) => {
      if (this.worker === w) this.worker = undefined;
      for (const [id, p] of this.pending) if (p.w === w) { clearTimeout(p.timer); p.reject(err); this.pending.delete(id); }
    };
    w.on("error", (e) => dead(e));
    w.on("exit", () => dead(new Error("The read-only worker stopped.")));
    w.unref();
    w.channel?.unref();
    return w;
  }

  private dispatch<T>(sql: string, params: unknown[], timeoutMs: number): Promise<T[]> {
    if (this.closed) return Promise.reject(new Error("The read-only worker is closed."));
    const w = (this.worker ??= this.start());
    const id = this.nextId++;
    return new Promise<T[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        if (this.worker === w) this.worker = undefined;
        w.kill("SIGKILL");
        reject(new ReadonlyTimeout(timeoutMs));
      }, timeoutMs);
      this.pending.set(id, { w, resolve: resolve as (r: unknown[]) => void, reject, timer });
      w.send({ id, sql, params: params.map(toWire) });
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    const w = this.worker;
    this.worker = undefined;
    if (w) { const gone = new Promise((r) => w.once("exit", r)); w.kill("SIGKILL"); await gone; }
  }
}
