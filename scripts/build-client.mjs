// `npm run build`: bundles the browser side into public/assets (served by the Workers `assets` binding, which does not
// count toward the Worker size limit). wrangler bundles src/worker.ts itself on `wrangler deploy` / `wrangler dev`.
//   src/client/main.tsx  -> public/assets/app.js   (islands, hono/jsx/dom, passkey client)
//   src/client/styles.css -> public/assets/app.css  (globals.css + csv-import.css)
import { build } from "esbuild";
import { rmSync } from "node:fs";
import path from "node:path";
import { generatePlugins, reportPluginSizes } from "./gen-plugins.mjs";

const root = path.resolve(import.meta.dirname, "..");
// The Worker (wrangler runs this script as its build step) imports plugins/.registry.ts, so it is generated here.
let plugins;
try {
  plugins = await generatePlugins();
} catch (err) {
  console.error(err instanceof Error ? err.message.split("\n")[0] : String(err));
  process.exit(1);
}
const outdir = path.join(root, "public/assets");
rmSync(outdir, { recursive: true, force: true });

// Islands are written against `hono/jsx` (so they also render on the server); in the browser that is `hono/jsx/dom`.
const domHooks = {
  name: "hono-jsx-dom",
  setup(b) {
    b.onResolve({ filter: /^hono\/jsx$/ }, () => b.resolve("hono/jsx/dom", { kind: "import-statement", resolveDir: root }));
  },
};

const result = await build({
  entryPoints: [{ in: path.join(root, "src/client/main.tsx"), out: "app" }, { in: path.join(root, "src/client/styles.css"), out: "app" }],
  outdir, bundle: true, minify: true, format: "esm", target: "es2022", platform: "browser", metafile: true, logLevel: "warning",
  jsx: "automatic", jsxImportSource: "hono/jsx/dom", plugins: [domHooks], tsconfig: path.join(root, "tsconfig.json"),
  entryNames: "[name]",
  external: ["/fonts/*"], // self-hosted fonts in public/fonts are served as-is, not bundled
  define: { "process.env.NODE_ENV": '"production"' },
});
for (const [f, m] of Object.entries(result.metafile.outputs)) console.log(`${path.relative(root, f)}  ${(m.bytes / 1024).toFixed(1)} KiB`);
await reportPluginSizes(plugins);
