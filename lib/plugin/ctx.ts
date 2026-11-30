// PluginCtx: the supported surface a plugin sees. Everything here goes through the app's own data layer; a plugin
// still runs in-process with the database binding (see docs/extensibility.md 8.3), so this is a contract, not a wall.
import { readonlyQuery, type BindParam } from "../db";
import { dataFor, pluginNamespace } from "../data";
import { envVar } from "../env";
import { baseUrl, deleteSetting, getSecret, getSetting, localDate, prefs, setSecret, setSetting } from "../settings";
import type { ConfigField, PluginCtx } from "./index";

type WithFields = { id: string; fields?: ConfigField[] };

const plainKey = (id: string) => `plugin:${id}`;
const secretKey = (id: string) => `plugin:${id}:secret`;
/** OB_PLUGIN_<ID>_<KEY>, upper-cased. */
export const pluginEnvName = (id: string, key: string) => `OB_PLUGIN_${id.toUpperCase()}_${key.toUpperCase()}`;

/** Effective config: stored values (secrets decrypted), each overridden by its environment variable. */
export async function getPluginConfig(p: WithFields): Promise<Record<string, string | undefined>> {
  const fields = p.fields ?? [];
  const out: Record<string, string | undefined> = {};
  if (!fields.length) return out;
  const plain = (await getSetting<Record<string, string>>(plainKey(p.id))) ?? {};
  const secret = fields.some((f) => f.secret) ? ((await getSecret<Record<string, string>>(secretKey(p.id))) ?? {}) : {};
  for (const f of fields) {
    const stored = (f.secret ? secret : plain)[f.key];
    out[f.key] = envVar(pluginEnvName(p.id, f.key)) ?? (typeof stored === "string" && stored !== "" ? stored : undefined);
  }
  return out;
}

/**
 * Save values for declared fields (secrets encrypted with setSecret). Only keys present in `values` change;
 * undefined or "" clears a key. Unknown keys are rejected.
 */
export async function setPluginConfig(p: WithFields, values: Record<string, string | undefined>): Promise<void> {
  const fields = new Map((p.fields ?? []).map((f) => [f.key, f]));
  for (const k of Object.keys(values)) if (!fields.has(k)) throw new Error(`Plugin ${p.id} has no field "${k}".`);
  const plain = { ...((await getSetting<Record<string, string>>(plainKey(p.id))) ?? {}) };
  const secret = { ...((await getSecret<Record<string, string>>(secretKey(p.id))) ?? {}) };
  for (const [k, v] of Object.entries(values)) {
    const target = fields.get(k)!.secret ? secret : plain;
    if (v === undefined || v === "") delete target[k]; else target[k] = String(v);
  }
  if (Object.keys(plain).length) await setSetting(plainKey(p.id), plain); else await deleteSetting(plainKey(p.id));
  if (Object.keys(secret).length) await setSecret(secretKey(p.id), secret); else await deleteSetting(secretKey(p.id));
}

/** Labels of required fields that have no value. */
export async function missingPluginConfig(p: WithFields): Promise<string[]> {
  const cfg = await getPluginConfig(p);
  return (p.fields ?? []).filter((f) => f.required && !cfg[f.key]).map((f) => f.label);
}

const toBind = (v: string | number | null): BindParam =>
  typeof v === "number" ? { type: "number", value: v } : { type: "text", value: v };

/** Build the ctx for one plugin call (tool run, and later provider sync and event handlers). */
export async function createPluginCtx(p: WithFields): Promise<PluginCtx> {
  const [config, { timezone }, origin] = await Promise.all([getPluginConfig(p), prefs(), baseUrl()]);
  return {
    id: p.id,
    query: async (sql, params = []) => (await readonlyQuery(sql, 500, params.map(toBind))).rows,
    config,
    data: dataFor(pluginNamespace(p.id)),
    today: localDate(timezone),
    baseUrl: origin,
    log: (message, data) => {
      if (data === undefined) console.log(`[plugin ${p.id}] ${message}`); else console.log(`[plugin ${p.id}] ${message}`, data);
    },
  };
}
