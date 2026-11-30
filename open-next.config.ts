import { defineCloudflareConfig } from "@opennextjs/cloudflare";

// `npm run build` runs `opennextjs-cloudflare build`, which by default would call `npm run build` again (a loop),
// so the inner Next.js build is named explicitly.
export default { ...defineCloudflareConfig(), buildCommand: "next build" };
