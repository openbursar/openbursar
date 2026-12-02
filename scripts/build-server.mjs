// `npm run build:server`: bundles the Node entry (src/node.ts) into dist/server.mjs with esbuild.
// `cloudflare:workers` (imported by @cloudflare/workers-oauth-provider, unresolvable on Node) is aliased to a stub.
// node:sqlite and other node: builtins stay external. The bundle expects ../public and ../migrations next to dist/.
import { build } from "esbuild";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { generatePlugins, reportPluginSizes } from "./gen-plugins.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// workers-oauth-provider logs a wrangler.jsonc CIMD warning at module load when Cloudflare.compatibilityFlags
// is absent; strip only that warning on Node while keeping CIMD disabled (do not spoof global_fetch_strictly_public).
const stripOAuthCimdWarning = {
  name: "strip-oauth-cimd-warning",
  setup(b) {
    b.onLoad({ filter: /@cloudflare[\\/]+workers-oauth-provider[\\/]+dist[\\/]+oauth-provider\.js$/ }, async (args) => {
      const src = await readFile(args.path, "utf8");
      const contents = src.replace(/console\.warn\("CIMD \(Client ID Metadata Document\) is disabled:[^)]*\)/, "void 0");
      return { contents, loader: "js" };
    });
  },
};

export async function buildServer({ outfile = path.join(root, "dist/server.mjs"), logLevel = "warning" } = {}) {
  const plugins = await generatePlugins();
  const result = await build({
    entryPoints: [path.join(root, "src/node.ts")],
    outfile, bundle: true, format: "esm", platform: "node", target: "node22", metafile: true, logLevel,
    alias: { "cloudflare:workers": path.join(root, "lib/runtime/cf-workers-stub.ts") },
    tsconfig: path.join(root, "tsconfig.json"),
    jsx: "automatic", jsxImportSource: "hono/jsx",
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [stripOAuthCimdWarning],
    // Some CommonJS dependencies (plaid's axios) call require() for node builtins.
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  });
  return { outfile, bytes: result.metafile.outputs[path.relative(process.cwd(), outfile)]?.bytes, plugins };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const { outfile, bytes, plugins } = await buildServer();
    console.log(`${path.relative(root, outfile)}  ${bytes ? (bytes / 1024).toFixed(1) + " KiB" : ""}`);
    await reportPluginSizes(plugins);
  } catch (err) {
    console.error(err instanceof Error ? err.message.split("\n")[0] : String(err));
    process.exit(1);
  }
}
