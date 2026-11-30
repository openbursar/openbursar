# Connect Claude and other MCP clients

Your MCP endpoint is `https://<your-site>/api/mcp`, for example `https://openbursar.<your-subdomain>.workers.dev/api/mcp`. It uses the Streamable HTTP transport and OAuth 2.1 with dynamic client registration, so clients register themselves. You approve each one once.

## claude.ai (web, desktop, mobile)

1. Go to **Settings → Connectors → Add custom connector**.
2. Name it, e.g. "My finances", and paste the URL.
3. Click **Connect**. You'll be sent to your OpenBursar site. Sign in with your passkey if asked, check that the consent page says it will return to **claude.ai**, then click **Allow**.

You can revoke access any time under **Settings → AI access** in OpenBursar. If you ever change your site's address, add the connector again on the new URL.

## Claude Code

OAuth:
```bash
claude mcp add --transport http bursar https://<your-site>/api/mcp
```
or with a static token (add a 16+ character `MCP_TOKEN` secret to your Worker first, then redeploy):
```bash
claude mcp add --transport http bursar https://<your-site>/api/mcp --header "Authorization: Bearer $MCP_TOKEN"
```

## Claude API (MCP connector)

```json
"mcp_servers": [{ "type": "url", "url": "https://<your-site>/api/mcp", "name": "bursar", "authorization_token": "<MCP_TOKEN>" }]
```

## Things to ask

- "Give me an overview of my finances."
- "What did I spend on restaurants this quarter vs last quarter?"
- "List my subscriptions and what they cost per month."
- "How has my net worth changed this year? What drove it?"
- "What's my portfolio allocation by asset type, and what are my biggest unrealized gains?"
