---
slug: "local-mcp"
title: "Local MCP (stdio and localhost)"
time: "About 5 minutes"
cost: "Free"
needs: "OpenBursar running with Node or Docker on the same machine as your agent"
outcome: "A terminal or desktop agent reading your data without public HTTPS"
time_checked: false  # estimate; time it on a clean account before publishing
---

# Local MCP (stdio and localhost)

Two ways to connect an AI agent on the same machine with no public HTTPS and no OAuth. These work with the Node
server and the Docker image. For a site on Cloudflare, use [connect-your-assistant.md](connect-your-assistant.md).

## 1. stdio: `node dist/server.mjs mcp`

Serves the same tools as the HTTP endpoint over the MCP stdio transport, against the local SQLite database.

- It never starts the HTTP server or the scheduler. It can run while the normal server is running against the same
  database file (SQLite WAL with a 5 s busy timeout).
- stdout carries only JSON-RPC; all logs (including Node's SQLite warning) go to stderr.
- `query_sql` uses the same read-only, time-limited connection as the HTTP server.
- Environment: `OB_DB_PATH` (default `/data/openbursar.db`). `BASE_URL` is not needed.
- `OWNER_PASSPHRASE` (or `OWNER_PASSPHRASE_FILE`) is optional. Every read tool works without it. The `refresh` tool
  syncs providers and must decrypt their stored secrets, so it works only when the passphrase is set; without it
  `refresh` returns an "unavailable" error that says so. The running server still syncs on its own schedule.

### Config file clients

The example below is for Claude Desktop (`claude_desktop_config.json`). Many other clients that launch local servers
use the same `mcpServers` shape; check your client's documentation for its file and format.

Running on the host (database file on disk):

```json
{
  "mcpServers": {
    "openbursar": {
      "command": "node",
      "args": ["/path/to/openbursar/dist/server.mjs", "mcp"],
      "env": { "OB_DB_PATH": "/path/to/data/openbursar.db" }
    }
  }
}
```

Against a Docker container (use your container name; the image's default `OB_DB_PATH` and passphrase are already in its environment):

```json
{
  "mcpServers": {
    "openbursar": {
      "command": "docker",
      "args": ["exec", "-i", "openbursar", "node", "dist/server.mjs", "mcp"]
    }
  }
}
```

(`-i` keeps stdin open; do not pass `-t`.)

### Command-line clients

Claude Code:

```bash
claude mcp add openbursar -- node /path/to/openbursar/dist/server.mjs mcp
# or, with a container:
claude mcp add openbursar -- docker exec -i openbursar node dist/server.mjs mcp
```

## 2. localhost HTTP with a static token

Set `MCP_TOKEN` (a long random string) in the server's environment; `/api/mcp` then accepts
`Authorization: Bearer <MCP_TOKEN>` without OAuth.

The token must be at least 16 characters; a shorter one is ignored. For example, with Claude Code:

```bash
export MCP_TOKEN=...   # same value the server was started with
claude mcp add --transport http openbursar http://localhost:3000/api/mcp \
  --header "Authorization: Bearer $MCP_TOKEN"
```

Any client that lets you add an HTTP server with a custom header works the same way.

Only send the token to `localhost` on your own computer, or over HTTPS. Never send it over plain HTTP across a network: it is a static secret that gives full read access. Generate it randomly, for example with `openssl rand -base64 32`.
