# Local MCP (stdio and localhost)

Two ways to connect a local agent (Claude Desktop, Claude Code, any MCP client) with no public HTTPS and no OAuth.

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

### Claude Desktop (`claude_desktop_config.json`)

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
      "args": ["exec", "-i", "openbursar", "node", "server.mjs", "mcp"]
    }
  }
}
```

(`-i` keeps stdin open; do not pass `-t`. Adjust the path to `server.mjs` if your image keeps it elsewhere.)

### Claude Code

```bash
claude mcp add openbursar -- node /path/to/openbursar/dist/server.mjs mcp
# or, with a container:
claude mcp add openbursar -- docker exec -i openbursar node server.mjs mcp
```

## 2. localhost HTTP with a static token

Set `MCP_TOKEN` (a long random string) in the server's environment; `/api/mcp` then accepts
`Authorization: Bearer <MCP_TOKEN>` without OAuth.

```bash
export MCP_TOKEN=...   # same value the server was started with
claude mcp add --transport http openbursar http://localhost:3000/api/mcp \
  --header "Authorization: Bearer $MCP_TOKEN"
```

Only use this over `localhost` or another trusted network: the token is a static bearer secret.
