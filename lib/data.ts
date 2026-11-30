// Owner-entered data: namespaced key/value rows in fin_data (migrations/0008_data.sql), readable by SQL and agents
// through the agent_data view. NOT FOR SECRETS. A pack's inputs live under namespace = pack id; a plugin's under
// x_<plugin id> (see dataFor). Values are text, at most 4096 bytes.
import { all, exec, first, sql } from "./db";

export const MAX_VALUE_BYTES = 4096;
export const MAX_KEY_LENGTH = 128;
export const MAX_NAMESPACE_LENGTH = 48;
const NAMESPACE_RE = /^[a-z][a-z0-9_]*$/;

export class DataError extends Error {}

export type DataValue = string | number;
export type DataRow = { key: string; value: string; updated_at: string };

function checkNamespace(ns: string) {
  if (typeof ns !== "string" || ns.length > MAX_NAMESPACE_LENGTH || !NAMESPACE_RE.test(ns)) {
    throw new DataError(`Invalid namespace "${ns}": use lowercase letters, digits and underscores, starting with a letter (at most ${MAX_NAMESPACE_LENGTH}).`);
  }
}
function checkKey(key: string) {
  if (typeof key !== "string" || key.length < 1 || key.length > MAX_KEY_LENGTH) throw new DataError(`Invalid key: 1 to ${MAX_KEY_LENGTH} characters.`);
}
function toText(value: DataValue): string {
  let text: string;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new DataError("Numbers must be finite.");
    text = String(value);
  } else if (typeof value === "string") text = value;
  else throw new DataError("Value must be a string or a number.");
  if (new TextEncoder().encode(text).length > MAX_VALUE_BYTES) throw new DataError(`Value is larger than ${MAX_VALUE_BYTES} bytes.`);
  return text;
}

export async function getData(namespace: string, key: string): Promise<string | undefined> {
  checkNamespace(namespace); checkKey(key);
  const r = await first<{ value: string }>(sql`select value from fin_data where namespace = ${namespace} and key = ${key}`);
  return r?.value;
}

/** Insert or replace. Numbers are stored as their decimal text. */
export async function setData(namespace: string, key: string, value: DataValue): Promise<void> {
  checkNamespace(namespace); checkKey(key);
  const text = toText(value);
  await exec(sql`
    insert into fin_data (namespace, key, value) values (${namespace}, ${key}, ${text})
    on conflict (namespace, key) do update set value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`);
}

/** Returns true when a row was removed. */
export async function deleteData(namespace: string, key: string): Promise<boolean> {
  checkNamespace(namespace); checkKey(key);
  return (await exec(sql`delete from fin_data where namespace = ${namespace} and key = ${key}`)) > 0;
}

/** Rows of a namespace ordered by key; optional literal key prefix. */
export async function listData(namespace: string, opts: { prefix?: string } = {}): Promise<DataRow[]> {
  checkNamespace(namespace);
  const prefix = opts.prefix ?? "";
  return all<DataRow>(sql`
    select key, value, updated_at from fin_data
    where namespace = ${namespace} and substr(key, 1, ${prefix.length}) = ${prefix} order by key`);
}

/** Remove a whole namespace (e.g. "Remove pack"). Returns the number of rows deleted. */
export async function deleteNamespace(namespace: string): Promise<number> {
  checkNamespace(namespace);
  return exec(sql`delete from fin_data where namespace = ${namespace}`);
}

/** The plugin-facing view (PluginCtx.data) bound to one namespace. set(key, null) deletes the key. */
export function dataFor(namespace: string) {
  checkNamespace(namespace);
  return {
    get: (key: string) => getData(namespace, key),
    async set(key: string, value: DataValue | null): Promise<void> {
      if (value === null) { await deleteData(namespace, key); return; }
      await setData(namespace, key, value);
    },
  };
}
/** Namespace for a plugin id. */
export const pluginNamespace = (id: string) => `x_${id}`;
