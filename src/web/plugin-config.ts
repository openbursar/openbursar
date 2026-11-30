// Owner-only: save a plugin's `fields` (Settings > Plugins). Secrets are stored encrypted by setPluginConfig.
import { Hono } from "hono";
import { jsonError } from "@/lib/http";
import { getPluginRegistry } from "@/lib/plugin/registry";
import { setPluginConfig } from "@/lib/plugin/ctx";
import { body, type WebEnv } from "./ctx";

export const pluginConfigApi = new Hono<WebEnv>();

/** body: { [fieldKey]: string } ("" clears a value). Only the keys present change. */
pluginConfigApi.post("/plugins/:id/config", async (c) => {
  if (!c.get("owner")) return jsonError("unauthorized", 401);
  const p = getPluginRegistry().plugins.find((x) => x.id === c.req.param("id"));
  if (!p) return jsonError("plugin not found", 404);
  const b = await body<Record<string, unknown>>(c);
  const values: Record<string, string> = {};
  for (const [k, v] of Object.entries(b)) {
    const f = p.fields.find((x) => x.key === k);
    if (!f) return jsonError(`${p.id} has no setting "${k}"`);
    if (typeof v !== "string" || v.length > 4096) return jsonError(`${f.label}: expected text of at most 4096 characters`);
    if (f.type === "boolean" && v !== "" && v !== "true" && v !== "false") return jsonError(`${f.label}: expected true or false`);
    values[k] = v;
  }
  await setPluginConfig(p, values);
  return c.json({ ok: true });
});
