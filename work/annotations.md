# Agent annotations scope (v0.2)

**Status:** not started — do after rules+queries (workstream 2) merges, since it touches category_user / note and auth.

Decision (Nov 30): agents may write *annotations only* — recategorize (category_user), tag, note — under a separate OAuth scope, off by default. Never connections, credentials, or money movement.

- [ ] Scope design with Supabase OAuth (custom access token hook or per-client allowlist in fin.settings)
- [ ] MCP tools: `set_category`, `add_note`, `tag_transactions` (only registered when the scope is granted)
- [ ] Settings toggle "Allow AI to annotate transactions" per connected app
- [ ] Audit log table of agent writes
