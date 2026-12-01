# Notes for coding agents

- Web layer: Hono (`src/web`), server-rendered with `hono/jsx`; interactive pieces are islands (`src/islands`) bundled by `npm run build` into `public/assets`. See "Web layer (Hono)" in `work/cloudflare.md`.
- Server code stays runtime-neutral: no Cloudflare-specific imports in `src/web`, `src/ui`, `src/islands` (bindings arrive via `lib/db.ts`).
- Tests: `npm test` (needs `OWNER_PASSPHRASE` set to 12+ characters; CI uses `ci-test-passphrase-0000000000`).
- Commits and pull requests carry no AI attribution: no `Co-Authored-By: Claude` or similar trailers, no `Claude-Session` links, and no "Generated with Claude Code" footer. Commit as the repository owner's git identity, not as an AI.
