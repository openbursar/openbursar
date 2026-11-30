// Plugin registry: validates the plugin modules found at build time (plugins/.registry.ts, written by
// scripts/gen-plugins.mjs), keeps the valid ones and a list of load errors, and runs plugin tools with a wall-clock
// limit. A plugin that fails a check is skipped with its error; the app still starts and serves.
import { PROVIDERS, ProviderError, type ConnRef, type Ctx, type Provider } from "../providers";
import { bindParams, normalizeParams, type QueryParam } from "../saved-queries";
import { createPluginCtx } from "./ctx";
import { MAX_PLUGIN_ID_LENGTH, MAX_TOOL_NAME_LENGTH, PLUGIN_API, PLUGIN_TOOL_TIMEOUT_MS, type ConfigField, type Plugin, type PluginCtx, type PluginTool, type ToolArgs } from "./index";

/** What the generated plugins/.registry.ts exports: one entry per plugins/<dir>/index.{ts,js}. */
export type PluginModule = { source: string; module: unknown };

export type ResolvedTool = { name: string; plugin: string; title: string; description: string; params: QueryParam[] };
export type LoadedPlugin = {
  id: string; version: string; source: string; plugin: Plugin;
  fields: ConfigField[]; tools: ResolvedTool[];
  /** Ids of the providers this plugin registered (they are also in PROVIDERS). */
  providers: string[];
  /** Most recent tool failures, newest last (in memory; for the Settings > Plugins page). */
  lastErrors: string[];
};
export type PluginLoadError = { source: string; id?: string; error: string };
export type PluginRegistry = { plugins: LoadedPlugin[]; errors: PluginLoadError[] };
/** Providers registered from plugins and currently in PROVIDERS (so a re-register can remove them). */
const registeredProviders: Provider<any>[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
const builtinProviderIds = () => PROVIDERS.filter((p) => !registeredProviders.includes(p)).map((p) => p.id);
/** The validated providers per loaded plugin, kept until registerPlugins binds them. */
const checkedProviders = new WeakMap<LoadedPlugin, Provider<unknown>[]>();
export type LoadOptions = {
  /** Names already taken by core tools; a plugin that registers one is skipped. */
  reservedTools?: Iterable<string>;
  /** Provider ids already taken (default: the built-in providers); a plugin provider that uses one is rejected. */
  reservedProviders?: Iterable<string>;
  timeoutMs?: number;
};

const ID_RE = /^[a-z][a-z0-9_]*$/;
const MAX_TOOLS = 32;
const MAX_PROVIDERS = 8;
const MAX_FIELDS = 20;
const MAX_ERRORS_KEPT = 10;
const MAX_RESULT_BYTES = 1_000_000;

export const pluginToolName = (pluginId: string, name: string) => `x_${pluginId}_${name}`;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string" && v.length > 0;

export function checkFields(raw: unknown): ConfigField[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > MAX_FIELDS) throw new Error(`fields must be a list of at most ${MAX_FIELDS} entries.`);
  const seen = new Set<string>();
  return raw.map((f, i) => {
    if (!isObj(f) || typeof f.key !== "string" || !ID_RE.test(f.key)) throw new Error(`fields[${i}]: key must match ${ID_RE}.`);
    if (!isStr(f.label)) throw new Error(`fields[${i}]: label is required.`);
    if (seen.has(f.key)) throw new Error(`fields: key "${f.key}" is used twice.`);
    seen.add(f.key);
    if (f.multiline !== undefined && typeof f.multiline !== "boolean") throw new Error(`fields[${i}]: multiline must be true or false.`);
    if (f.multiline === true && f.secret === true) throw new Error(`fields[${i}]: a secret field cannot be multiline.`);
    if (f.type !== undefined && f.type !== "text" && f.type !== "boolean") throw new Error(`fields[${i}]: type must be "text" or "boolean".`);
    if (f.type === "boolean" && (f.secret === true || f.multiline === true)) throw new Error(`fields[${i}]: a boolean field cannot be secret or multiline.`);
    return { key: f.key, label: f.label, ...(f.type === "boolean" ? { type: "boolean" as const } : {}), ...(f.secret === true ? { secret: true } : {}), ...(f.multiline === true ? { multiline: true } : {}), ...(f.required === true ? { required: true } : {}), ...(isStr(f.help) ? { help: f.help } : {}) };
  });
}

function checkTools(id: string, raw: unknown, taken: Set<string>): ResolvedTool[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > MAX_TOOLS) throw new Error(`tools must be a list of at most ${MAX_TOOLS} entries.`);
  const mine = new Set<string>();
  const out = raw.map((t, i) => {
    if (!isObj(t) || typeof t.name !== "string" || !ID_RE.test(t.name)) throw new Error(`tools[${i}]: name must match ${ID_RE}.`);
    const full = pluginToolName(id, t.name);
    if (full.length > MAX_TOOL_NAME_LENGTH) throw new Error(`Tool ${full} is longer than ${MAX_TOOL_NAME_LENGTH} characters.`);
    if (taken.has(full) || mine.has(full)) throw new Error(`Tool name ${full} is already taken.`);
    mine.add(full);
    if (!isStr(t.title) || !isStr(t.description)) throw new Error(`Tool ${full}: title and description are required.`);
    if (typeof t.run !== "function") throw new Error(`Tool ${full}: run must be a function.`);
    let params: QueryParam[];
    try { params = normalizeParams(t.params ?? []); } catch (e) { throw new Error(`Tool ${full}: ${(e as Error).message}`); }
    return { name: full, plugin: id, title: t.title, description: t.description, params };
  });
  for (const n of mine) taken.add(n);
  return out;
}

const CONNECT_KINDS = ["token", "redirect"];
const PROVIDER_METHODS = ["begin", "disconnect", "webhook"] as const;

/** Validate one plugin provider. Returns the checked provider (fields normalized); throws on the first problem. */
function checkProvider(raw: unknown, i: number, builtin: Set<string>, seen: Set<string>): Provider<unknown> {
  const where = `providers[${i}]`;
  if (!isObj(raw)) throw new Error(`${where} must be an object.`);
  if (typeof raw.id !== "string" || !ID_RE.test(raw.id) || raw.id.length > MAX_PLUGIN_ID_LENGTH) throw new Error(`${where}: id must match ${ID_RE} (at most ${MAX_PLUGIN_ID_LENGTH} characters).`);
  if (builtin.has(raw.id)) throw new Error(`${where}: provider id "${raw.id}" is taken by a built-in provider.`);
  if (seen.has(raw.id)) throw new Error(`${where}: provider id "${raw.id}" is already used by another provider.`);
  if (!isStr(raw.name) || !isStr(raw.description)) throw new Error(`${where}: name and description are required.`);
  if (!isObj(raw.capabilities)) throw new Error(`${where}: capabilities is required ({ transactions, holdings, webhooks }).`);
  if (!isObj(raw.connect) || typeof raw.connect.kind !== "string" || !CONNECT_KINDS.includes(raw.connect.kind)) throw new Error(`${where}: connect.kind must be one of ${CONNECT_KINDS.join(", ")}.`);
  const fields = checkFields(raw.fields);
  if (raw.connect.kind === "token" && !fields.length) throw new Error(`${where}: a "token" provider needs fields (they make up the connect form).`);
  if (raw.configSchema !== undefined || raw.configFromEnv !== undefined || raw.validateConfig !== undefined) throw new Error(`${where}: plugin providers take their settings from the plugin's fields (ctx.config); configSchema, configFromEnv and validateConfig are not supported.`);
  if (typeof raw.complete !== "function" || typeof raw.sync !== "function") throw new Error(`${where}: complete and sync must be functions.`);
  if (raw.connect.kind === "redirect" && typeof raw.begin !== "function") throw new Error(`${where}: a "redirect" provider needs begin().`);
  for (const m of PROVIDER_METHODS) if (raw[m] !== undefined && typeof raw[m] !== "function") throw new Error(`${where}: ${m} must be a function.`);
  return { ...(raw as unknown as Provider<unknown>), ...(fields.length ? { fields } : {}) };
}

/**
 * What core passes to a plugin provider's complete/sync/begin/disconnect/webhook: the provider ctx (today, baseUrl,
 * reason) over the plugin ctx (id, query, data, log), with `config` = the plugin's `fields` values.
 */
export type PluginProviderCtx = Ctx<Record<string, string | undefined>> & PluginCtx;

/**
 * Plugins cannot import ProviderError, so any Error they throw becomes one: the message is shown in the connect form
 * and in the connection's error; `needsReauth: true`, `code` and `hint` properties on the thrown error are kept.
 */
function asProviderError(e: unknown): ProviderError {
  if (e instanceof ProviderError) return e;
  const o = (isObj(e) ? e : {}) as Record<string, unknown>;
  const msg = e instanceof Error ? e.message : typeof e === "string" ? e : "The provider plugin failed.";
  return new ProviderError(msg, typeof o.code === "string" ? o.code : undefined, o.needsReauth === true, typeof o.hint === "string" ? o.hint : undefined);
}

/** Wrap a provider so every call gets the plugin ctx (ctx.data, ctx.query, ctx.log, plugin config) on top of Ctx. */
function bindProvider(p: Provider<unknown>, plugin: { id: string; fields?: ConfigField[] }): Provider<unknown> {
  const wrap = <A extends unknown[], R>(fn: (ctx: Ctx<unknown>, ...a: A) => Promise<R>) =>
    async (ctx: Ctx<unknown>, ...a: A): Promise<R> => {
      const base = await createPluginCtx(plugin);
      try { return await fn({ ...base, ...ctx, config: base.config } as PluginProviderCtx, ...a); } catch (e) { throw asProviderError(e); }
    };
  const out: Provider<unknown> = { ...p, complete: wrap((c, payload: Record<string, unknown>) => p.complete(c, payload)), sync: wrap((c, conn: ConnRef) => p.sync(c, conn)) };
  if (p.begin) out.begin = wrap((c, input: Parameters<NonNullable<Provider["begin"]>>[1]) => p.begin!(c, input));
  if (p.disconnect) out.disconnect = wrap((c, conn: ConnRef) => p.disconnect!(c, conn));
  if (p.webhook) out.webhook = wrap((c, req: Request, body: string) => p.webhook!(c, req, body));
  return out;
}

/** Validate modules. Never throws: every problem becomes an entry in `errors` and skips that plugin. */
export function loadPlugins(modules: readonly PluginModule[], opts: LoadOptions = {}): PluginRegistry {
  const plugins: LoadedPlugin[] = [];
  const errors: PluginLoadError[] = [];
  const ids = new Set<string>();
  const taken = new Set<string>(opts.reservedTools ?? []);
  const takenProviders = new Set<string>(opts.reservedProviders ?? builtinProviderIds());
  for (const m of modules) {
    let id: string | undefined;
    try {
      const raw = isObj(m.module) && "default" in m.module ? m.module.default : m.module;
      if (!isObj(raw)) throw new Error("The module has no default export (export default { id, version, apiVersion, ... }).");
      id = typeof raw.id === "string" ? raw.id : undefined;
      if (!id || id.length > MAX_PLUGIN_ID_LENGTH || !ID_RE.test(id)) throw new Error(`Invalid plugin id "${String(raw.id)}": use lowercase letters, digits and underscores, starting with a letter (at most ${MAX_PLUGIN_ID_LENGTH}).`);
      if (raw.apiVersion !== PLUGIN_API) throw new Error(`Unsupported apiVersion ${String(raw.apiVersion)} (this app supports ${PLUGIN_API}).`);
      if (!isStr(raw.version)) throw new Error("version must be a non-empty string.");
      if (ids.has(id)) throw new Error(`Plugin id "${id}" is already used by another plugin.`);
      if (raw.providers !== undefined && (!Array.isArray(raw.providers) || raw.providers.length > MAX_PROVIDERS)) throw new Error(`providers must be a list of at most ${MAX_PROVIDERS} entries.`);
      if (raw.on !== undefined && !isObj(raw.on)) throw new Error("on must be an object.");
      const fields = checkFields(raw.fields);
      const tools = checkTools(id, raw.tools, new Set(taken));
      const mine = new Set<string>();
      const providers = ((raw.providers as unknown[] | undefined) ?? []).map((p, i) => { const c = checkProvider(p, i, takenProviders, mine); mine.add(c.id); return c; });
      for (const t of tools) taken.add(t.name);
      for (const pid of mine) takenProviders.add(pid);
      ids.add(id);
      const loaded: LoadedPlugin = { id, version: raw.version, source: m.source, plugin: raw as unknown as Plugin, fields, tools, providers: providers.map((p) => p.id), lastErrors: [] };
      checkedProviders.set(loaded, providers);
      plugins.push(loaded);
    } catch (e) {
      errors.push({ source: m.source, ...(id ? { id } : {}), error: (e as Error).message });
      console.error(`plugin ${m.source} skipped: ${(e as Error).message}`);
    }
  }
  return { plugins, errors };
}

let current: PluginRegistry = { plugins: [], errors: [] };
let timeoutMs = PLUGIN_TOOL_TIMEOUT_MS;

/** Called once by each entry point (src/worker.ts, src/node.ts) with the generated module list. */
export function registerPlugins(modules: readonly PluginModule[], opts: LoadOptions = {}): PluginRegistry {
  timeoutMs = opts.timeoutMs ?? PLUGIN_TOOL_TIMEOUT_MS;
  for (const p of registeredProviders.splice(0)) { const i = PROVIDERS.indexOf(p); if (i >= 0) PROVIDERS.splice(i, 1); }
  current = loadPlugins(modules, opts);
  // Plugin providers join the built-in ones: setup and Settings render their connect form from `fields`.
  for (const lp of current.plugins) {
    for (const p of checkedProviders.get(lp) ?? []) { const bound = bindProvider(p, lp); registeredProviders.push(bound); PROVIDERS.push(bound); }
  }
  return current;
}
export const getPluginRegistry = (): PluginRegistry => current;
export const findPlugin = (id: string) => current.plugins.find((p) => p.id === id);

function noteError(p: LoadedPlugin, message: string) {
  p.lastErrors.push(message);
  if (p.lastErrors.length > MAX_ERRORS_KEPT) p.lastErrors.shift();
  console.error(`plugin ${p.id}: ${message}`);
}

function withTimeout<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const limit = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms / 1000} s.`)), ms); });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

/**
 * Run a plugin tool: apply parameter defaults and coercion, build the ctx, call run() with a wall-clock limit and
 * return the result as JSON text. Failures are recorded on the plugin and rethrown for the caller to report.
 */
export async function runPluginTool(tool: ResolvedTool, args: Record<string, unknown> = {}): Promise<string> {
  const p = findPlugin(tool.plugin);
  const def = (p?.plugin.tools ?? []).find((t: PluginTool) => pluginToolName(tool.plugin, t.name) === tool.name);
  if (!p || !def) throw new Error(`Plugin tool ${tool.name} is not registered.`);
  try {
    const bound = await bindParams(tool.params, args);
    const a: ToolArgs = Object.fromEntries(tool.params.map((d, i) => [d.name, bound[i].value]));
    const ctx = await createPluginCtx(p);
    const result = await withTimeout(Promise.resolve().then(() => def.run(a, ctx)), timeoutMs, `Tool ${tool.name}`);
    const text = JSON.stringify(result === undefined ? null : result);
    if (text === undefined) throw new Error("The result is not JSON-serializable.");
    if (text.length > MAX_RESULT_BYTES) throw new Error(`The result is larger than ${MAX_RESULT_BYTES} bytes; return less.`);
    return text;
  } catch (e) {
    noteError(p, `${tool.name}: ${e instanceof Error ? e.message : String(e)}`);
    throw e;
  }
}
