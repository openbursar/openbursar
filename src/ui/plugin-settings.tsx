// Settings > Plugins: for each loaded plugin that declares `fields`, the generic form (the ConnectForm island in
// "config" mode). Server only. Secrets are never sent to the page: it only learns which ones are saved.
import { getPluginRegistry } from "@/lib/plugin/registry";
import { getPluginConfig, pluginEnvName } from "@/lib/plugin/ctx";
import { envVar } from "@/lib/env";
import { getSecret } from "@/lib/settings";
import { ConnectForm } from "../islands/connect-form";

export const pluginConfigUrl = (id: string) => `/api/plugins/${encodeURIComponent(id)}/config`;

export async function PluginSettings() {
  const withFields = getPluginRegistry().plugins.filter((p) => p.fields.length);
  if (!withFields.length) return null;
  const rows = await Promise.all(withFields.map(async (p) => {
    const cfg = await getPluginConfig(p);
    const stored = p.fields.some((f) => f.secret) ? ((await getSecret<Record<string, string>>(`plugin:${p.id}:secret`)) ?? {}) : {};
    const locked = p.fields.filter((f) => envVar(pluginEnvName(p.id, f.key)) !== undefined).map((f) => f.key);
    return {
      p, locked,
      saved: p.fields.filter((f) => f.secret && (stored[f.key] || locked.includes(f.key))).map((f) => f.key),
      initial: Object.fromEntries(p.fields.filter((f) => !f.secret && cfg[f.key] !== undefined).map((f) => [f.key, cfg[f.key] as string])),
    };
  }));
  return (
    <section className="card" id="plugins">
      <div className="card-head"><h2 className="card-title">Plugins</h2></div>
      {rows.map(({ p, locked, saved, initial }) => (
        <div key={p.id}>
          <h3 className="label mt-2">{p.id} <span className="muted">{p.version}</span></h3>
          <ConnectForm provider={p.id} name={p.id} kind="config" endpoint={pluginConfigUrl(p.id)} fields={p.fields.map((f) => ({ ...f }))} saved={saved} initial={initial} locked={locked} />
        </div>
      ))}
    </section>
  );
}
