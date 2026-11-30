# Connect Claude and other MCP clients

Your MCP endpoint is `https://<your-app>/api/mcp`. It uses the Streamable HTTP transport and OAuth 2.1 through Supabase Auth.

## claude.ai (web, desktop, mobile)

1. Go to **Settings → Connectors → Add custom connector**.
2. Name it, e.g. "My finances", and paste the URL.
3. Click **Connect**. You'll be sent to your OpenBursar consent page (check that it says it will return to **claude.ai**). Sign in if needed, then click **Allow**.

You can revoke access any time under **Settings → AI access** in OpenBursar.

## Claude Code

OAuth:
```bash
claude mcp add --transport http bursar https://<your-app>/api/mcp
```
or with a static token (set `MCP_TOKEN` in Vercel first):
```bash
claude mcp add --transport http bursar https://<your-app>/api/mcp --header "Authorization: Bearer $MCP_TOKEN"
```

## Claude API (MCP connector)

```json
"mcp_servers": [{ "type": "url", "url": "https://<your-app>/api/mcp", "name": "bursar", "authorization_token": "<MCP_TOKEN>" }]
```

## Things to ask

- "Give me an overview of my finances."
- "What did I spend on restaurants this quarter vs last quarter?"
- "List my subscriptions and what they cost per month."
- "How has my net worth changed this year? What drove it?"
- "What's my portfolio allocation by asset type, and what are my biggest unrealized gains?"
