# Running OpenBursar in Docker

OpenBursar runs as one small container with one database file. You pick how far to take it. Each step takes more
effort than the one before, and each unlocks more:

| Path | Effort | What works |
|---|---|---|
| 1. **Try it** on `http://localhost:3000` | 2 minutes | The dashboard on that machine. Claude Code on that machine. |
| 2. **Private** with Tailscale Serve | 15 minutes | HTTPS on your own devices (your tailnet). Dashboard and Claude Code from those devices. |
| 3. **Public** with a Cloudflare Tunnel (or Tailscale Funnel, or your own reverse proxy) | 30+ minutes, and a domain | Everything above, plus **claude.ai**. Only this path works with claude.ai. It is more work than the Cloudflare "Deploy" button, so if claude.ai is all you want, use that instead. |

| Address you open | Dashboard login | claude.ai | Claude Code | Claude Desktop app |
|---|---|---|---|---|
| `http://localhost:3000` | yes, same machine | no | yes, same machine | not through its connector screen; use `MCP_TOKEN` with a bridge such as `mcp-remote` |
| A LAN address such as `http://192.168.1.5:3000` or `http://nas.local:3000` | **no**: browsers refuse passkeys on plain HTTP and on IP addresses | no | no | no |
| Tailscale Serve (`https://name.tailnet.ts.net`) | yes, tailnet devices | no | yes, tailnet devices | as the localhost row |
| Tailscale Funnel | yes | yes (untested) | yes | yes |
| Cloudflare Tunnel or reverse proxy on your own domain | yes | yes | yes | yes |

Because of that second row, the container only publishes on `127.0.0.1`. Do not change that to expose it on your
network; add HTTPS instead.

## Quickstart (localhost)

You need Docker with Compose (Docker Desktop, or Docker Engine on Linux).

```sh
mkdir openbursar && cd openbursar
curl -fsSLO https://raw.githubusercontent.com/<owner>/openbursar/main/docker-compose.yml
# one long random phrase, 20+ characters; keep a copy in your password manager
openssl rand -base64 24 > passphrase.txt
chmod 444 passphrase.txt     # the container runs as an unprivileged user and must be able to read it
docker compose up -d
```

Open <http://localhost:3000> and enter the passphrase to claim your instance, then add a passkey.

The passphrase does two jobs: it is your setup code, and it derives the key that encrypts your bank credentials.
**If you lose it you must reconnect your banks.** Back it up.

Check on it:

```sh
docker compose ps            # "healthy" after about 15 seconds
docker compose logs -f openbursar
```

Other variables you may set in a `.env` file next to `docker-compose.yml`:

| Variable | Default | Meaning |
|---|---|---|
| `BASE_URL` | `http://localhost:3000` | The public address people type. Must be `https://...` (plain `http` only for localhost). |
| `OB_PORT` | `3000` | The port published on `127.0.0.1`. |
| `OB_SYNC` | `on` | `off` stops the automatic bank sync. |
| `OB_IMAGE` | `ghcr.io/openbursar/openbursar:release` | Use a specific version tag to pin. |

The image also understands `MCP_TOKEN` (a static token for local MCP clients) and `PLAID_*` (bank connection
settings); add them under `environment:` in the compose file. Plain `docker run` works too:

```sh
docker run -d --name openbursar -p 127.0.0.1:3000:3000 -v openbursar-data:/data \
  -e OWNER_PASSPHRASE='your long passphrase' ghcr.io/openbursar/openbursar:release
```

## Local use (Claude Desktop / Claude Code)

No tunnel needed: local Claude apps can talk to the container directly.

- **stdio** (Claude Desktop, Claude Code): Claude launches `docker exec -i openbursar node dist/server.mjs mcp`.
- **localhost HTTP** (Claude Code): `http://localhost:3000/api/mcp` with `Authorization: Bearer $MCP_TOKEN`.

Copy-paste configs are in [local-mcp.md](local-mcp.md).

## Public HTTPS with a Cloudflare Tunnel (for claude.ai)

You need a domain whose DNS is on Cloudflare.

1. In the Cloudflare dashboard open **Zero Trust > Networks > Tunnels**, create a tunnel and copy its token.
2. Add a **public hostname** to the tunnel, for example `bursar.example.com`, with service
   `http://openbursar:3000`.
3. **Choose the hostname now.** Passkeys are tied to the hostname and cannot move to another one, and claude.ai
   remembers it too. Quick tunnels (`trycloudflare.com`) get a new hostname on every start, so they do not work.
4. Start both containers:

   ```sh
   BASE_URL=https://bursar.example.com TUNNEL_TOKEN=<the token> \
     docker compose --profile cloudflared up -d
   ```

   (Or put both lines in `.env`.) Open `https://bursar.example.com`, claim the instance and add a passkey.
5. In claude.ai add a custom connector pointing at `https://bursar.example.com/api/mcp`.

`BASE_URL` is trusted over whatever the browser sends, so a wrong value shows up as login failures, not as a
security hole. If you use your own reverse proxy (Caddy, nginx, Traefik) instead, forward to `127.0.0.1:3000` and
set `BASE_URL` to the public address.

Tailscale users: `tailscale serve --bg 3000` gives you an HTTPS address on your tailnet; set `BASE_URL` to it.
`tailscale funnel` makes it public and needs HTTPS certificates and the `funnel` attribute in your tailnet policy.

## Where your data lives

Everything is in one SQLite file, `openbursar.db`, in the `openbursar-data` Docker volume (mounted at `/data`).
The container is read-only except for that volume. If you swap the volume for a folder (`./data:/data`), the folder
must be writable by uid 1000; otherwise the container stops and the log names the user id it needs.

## Backups

```sh
docker compose exec openbursar node dist/server.mjs backup
docker compose cp openbursar:/data/backups ./backups
```

This writes a consistent copy (safe while the app runs) to `/data/backups/openbursar-<timestamp>.db`. The file does
**not** contain the encryption key, so a leaked backup reveals no bank tokens; to restore you need the same
passphrase. Copy backups somewhere other than the same disk. Pass a path to choose the file name:
`node dist/server.mjs backup /data/backups/before-upgrade.db`.

To restore, stop the stack, put the file at `/data/openbursar.db` in the volume (for example with a throwaway
`docker run --rm -v <volume>:/data -v $PWD:/b alpine cp /b/file.db /data/openbursar.db`, then
`chown 1000:1000` it), and start again with the same passphrase.

## Upgrades

```sh
docker compose pull
docker compose up -d
```

Database changes apply automatically at start-up and are never destructive. Take a backup first if you like; there
is no downgrade, but restoring the backup and the older image works.

Building from source instead: `docker compose build` uses the `Dockerfile` in the repository.

## Troubleshooting

- **The container exits saying the data directory is not writable by uid ...**: the volume or folder is owned by a
  different user. `chown` it to that uid, or use a named volume.
- **`BASE_URL ... must be https://`**: you set a plain `http://` address that is not localhost. Add HTTPS.
- **Passkey prompt never appears**: you are on a LAN address or plain HTTP. Use `localhost` or an HTTPS hostname.
- **claude.ai cannot connect**: check `https://<your host>/healthz` loads from outside, and that `BASE_URL` matches
  the address exactly (no trailing path).
