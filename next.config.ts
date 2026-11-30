import type { NextConfig } from "next";
import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";

// Gives `next dev` access to the local D1/KV bindings from wrangler.jsonc (state in .wrangler/state).
if (process.env.NODE_ENV === "development") initOpenNextCloudflareForDev();

const config: NextConfig = {};
export default config;
