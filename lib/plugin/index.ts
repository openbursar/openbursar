// The plugin contract (API version 1). Types only, plus the version constant: a plugin needs no imports at all.
// Authors copy a folder into plugins/ (see plugins/README.md); core loads it through lib/plugin/registry.ts.
import type { Provider } from "../providers/types";

export const PLUGIN_API = 1;

/** Cap on ids so that the data namespace x_<id> fits fin_data's 48-character limit. */
export const MAX_PLUGIN_ID_LENGTH = 46;
/** MCP clients reject tool names longer than this; x_<id>_<name> must fit. */
export const MAX_TOOL_NAME_LENGTH = 64;
export const PLUGIN_TOOL_TIMEOUT_MS = 10_000;

export type PluginParamType = "text" | "number" | "date";

/**
 * One tool input. The same vocabulary as saved-query parameters; core builds the MCP schema from it.
 * `date` accepts YYYY-MM-DD and, as a default, today / today-30d / month_start / year_start.
 * `required` is ignored when a default is given.
 */
export interface PluginParam {
  name: string;                   // ^[a-z][a-z0-9_]*$
  type: PluginParamType;
  required?: boolean;
  default?: string | number | null;
  description?: string;
}

/** One entry of the form shown on Settings > Plugins (and, for providers, the connect form). */
export interface ConfigField {
  key: string;                    // ^[a-z][a-z0-9_]*$; env override OB_PLUGIN_<ID>_<KEY>
  label: string;
  secret?: boolean;               // stored encrypted, never shown again
  required?: boolean;
  help?: string;
  /** A multi-line text box (several values, one per line, e.g. property addresses). The value is one string with
   *  newlines; split it yourself. Not combinable with `secret`. */
  multiline?: boolean;
  /** "boolean" shows a checkbox and stores "true" or "false" (read it as `ctx.config.key === "true"`). Default "text".
   *  Not combinable with `secret` or `multiline`. */
  type?: "text" | "boolean";
}

export type ToolArgs = Record<string, string | number | null>;

export interface PluginTool {
  name: string;                   // registered as x_<plugin id>_<name>
  title: string;
  description: string;
  params: PluginParam[];          // at most 8
  /** Return anything JSON-serializable. Throw to report an error to the agent. Wall-clock limit: 10 s. */
  run(args: ToolArgs, ctx: PluginCtx): Promise<unknown> | unknown;
}

export interface PluginCtx {
  /** The plugin's id. */
  id: string;
  /** Read-only SQL over the agent_* views, through the same sandbox as query_sql (max 500 rows). Parameters are $1..$n. */
  query(sql: string, params?: (string | number | null)[]): Promise<Record<string, unknown>[]>;
  /** Values of `fields`; secrets decrypted. The env variable OB_PLUGIN_<ID>_<KEY> overrides the stored value. */
  config: Record<string, string | undefined>;
  /** Rows in fin_data under namespace x_<id>, readable by SQL and agents through agent_data. Not for secrets. set(key, null) deletes. */
  data: { get(key: string): Promise<string | undefined>; set(key: string, value: string | number | null): Promise<void> };
  /** Household-local YYYY-MM-DD. */
  today: string;
  /** Public origin of this deployment. */
  baseUrl: string;
  log(message: string, data?: unknown): void;
}

export interface Plugin {
  id: string;                     // ^[a-z][a-z0-9_]*$, at most 46 characters; prefixes everything the plugin registers
  version: string;
  apiVersion: 1;
  fields?: ConfigField[];
  tools?: PluginTool[];
  /** Provider plugins: appear in PROVIDERS (setup, Settings, sync). `connect.kind` is "token" (with `fields`) or "redirect". complete/sync/begin/disconnect/webhook receive `Ctx` merged with `PluginCtx` (ctx.data, ctx.config = plugin fields, ctx.query, ctx.log). Ids must not equal a built-in provider id. */
  providers?: Provider[];
  /** Event handlers (F3); accepted and kept by the loader today. */
  on?: Record<string, (event: unknown, ctx: PluginCtx) => Promise<void>>;
}
