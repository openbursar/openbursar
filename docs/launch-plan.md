# Launch plan (archived draft)

> **Archived, out of date.** This draft was written for the old Vercel + Supabase version and a Claude-only pitch.
> OpenBursar now runs on Cloudflare Workers (with Docker as the secondary path) and is positioned as "your financial
> data, privately readable by your AI", for any MCP client. Kept for its channel list and checklist ideas; don't
> quote its positioning, audiences or deploy steps.

## Positioning

**One line:** *Your own finance dashboard that Claude can read: self-hosted on your Vercel + Supabase, one-click deploy, read-only, MIT.*

What makes it different, in priority order:
1. **Agent-native.** An MCP server with OAuth that works as a claude.ai connector out of the box. Nothing else on GitHub does this with history and a dashboard.
2. **Own your data.** Your deployment, your database, your Plaid keys. Read-only, with no money movement.
3. **Actually easy.** Deploy button, an in-app setup wizard, and a sandbox test bank in one click.
4. **Hackable.** A stable `agent.*` SQL contract and an extension system.

Audiences: (a) Claude and MCP power users, (b) self-hosters and quantified-self people, (c) developers who want a Plaid + Supabase + Next.js reference app, (d) refugees from discontinued personal-finance apps.

## Pre-launch checklist (≈2 weeks)

- [ ] Final name, logo, domain, and a GitHub org with the repo renamed.
- [ ] **Public demo deployment** with seeded fake data: read-only dashboard plus an MCP endpoint behind a public demo token. Visitors can add it to Claude and try it in 60 seconds. This is the strongest asset.
- [ ] 90-second video: Deploy → test bank → ask Claude "what changed in my spending this month?" Also a GIF for the README.
- [ ] README polish: hero screenshot, "Deploy" button above the fold, FAQ (Plaid cost, security, "is my data sent anywhere?").
- [ ] `docs/security.md` reviewed by someone external. Pin a short threat-model section.
- [ ] 10 good-first-issues labeled, CONTRIBUTING.md, an extension example repo.
- [ ] Verify the deploy flow end to end on a fresh Vercel account and a fresh Supabase account (it's the funnel).
- [ ] Listing assets: 1200×630 social card, short and long descriptions.

## Launch week

| day | channel | notes |
|---|---|---|
| Tue | **Show HN**: "Show HN: Open-source finance dashboard your AI agent can query (Plaid, Supabase, MCP)" | 8–9am PT. First comment: why I built it, security model, demo link. Stay in the thread all day. |
| Tue | X / Bluesky / LinkedIn thread with the video | Tag MCP, Supabase and Vercel community accounts. |
| Wed | r/selfhosted, r/ClaudeAI, r/mcp, r/nextjs, r/Supabase | Follow each sub's self-promo rules; lead with the demo, not the pitch. |
| Wed | MCP registries: official MCP Registry, Smithery, Glama, PulseMCP, mcp.so; PR to awesome-mcp-servers | Remote server with OAuth is a differentiator in listings. |
| Thu | **Vercel Templates** submission and **Supabase "Made with Supabase"** / partner gallery | Ongoing deploy traffic, not just launch-day traffic. |
| Thu | Blog post: "How to give Claude read-only access to your finances, safely" (dev.to + personal blog) | Evergreen SEO; walks through the OAuth and sandbox design. |
| Fri | Product Hunt | Optional; consumer-ish audience. |
| later | Newsletters: Console.dev, TLDR, Bytes, MCP-focused newsletters; podcasts and YouTube creators in the self-hosting space | Pitch with the demo link. |

## After launch

- Respond to every issue within 24h for the first month. Ship a visible fix within days of launch.
- Weekly changelog posts. Showcase community extensions in the README ("Extensions gallery").
- Add providers people request most (likely SimpleFIN and EU aggregators) to widen the audience.
- Consider Docker / non-Vercel deploy if r/selfhosted demand is strong (it's also required for awesome-selfhosted).

## Metrics

GitHub stars and forks, Vercel template deploys, demo-MCP connections, issues/PRs from non-maintainers, and extension count. Success at 90 days ≈ 1k stars, 300 deployments, 10 outside contributors.

## Risks

- **Trust.** People are wary of connecting finances to AI. Lead with read-only, self-hosted, and an auditable security model, and keep the demo on fake data.
- **Plaid friction.** Production approval and cost are the biggest drop-off. The sandbox-first flow, honest cost docs, and future SimpleFIN support all mitigate this.
- **Supabase OAuth server is in beta.** Track it, and keep the fallback plan in DESIGN.md.
- **Name collisions.** Check trademarks before buying the domain.
