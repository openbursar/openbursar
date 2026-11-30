# Extensibility build progress

Plan: docs/extensibility.md §12. Each milestone = branch `ext/*` off `cloudflare`, implemented by a Sonnet agent in its own worktree (/home/user/ob-<name>), verified and merged locally by the lead, then pushed (auto-deploys).

Order: see docs/extensibility.md §12.9 (plugins first): A1a, B1 → A1b, A1c, A2, S1, C4a → A3, F1a → F1b → F1c → Z1 → K1 → C1 → …

| Milestone | Status | Notes |
|---|---|---|
| A1a Node entry | merged | src/node.ts, dist/server.mjs; OAuth works on Node via cloudflare:workers stub |
| B1 Contract snapshot | merged | 0006 agent_meta; contract test |
| A1b Node hardening | in progress | |
| A1c Read-only worker | in progress | |
| A2 Scheduler + backup | in progress | |
| S1 Fresh-auth gate | in progress | |
| C4a Owner data core | in progress | migration 0008 |
